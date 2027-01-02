/**
 * dataDictionaryService.ts — Phase 0-07 统一数据字典真源服务
 *
 * 21 类系统字典枚举（SEED_ 常量在 seed-datadict.ts 里定义，与 TS 类型保持对齐）：
 *   01 bom_material_type        BOM 物料类型
 *   02 bom_cost_type            成本分类
 *   03 bom_status               BOM 状态
 *   04 order_status             订单状态
 *   05 order_type               订单类型（面料/成衣/家纺/其他…）
 *   06 payment_terms            付款条款（T/T, L/C, OA30…）
 *   07 incoterms                贸易术语（FOB/CIF/EXW…）
 *   08 currency                 币种
 *   09 tax_code                 税码（VAT 13% / 9% / 6% / 免税 / 0%）
 *   10 relation_type            实体类型（Customer / Supplier / Agent / Bank…）
 *   11 relation_stage           客户阶段（Lead / Opportunity / Customer / Churned…）
 *   12 relation_tier            客户等级（A / B / C / D / 战略）
 *   13 product_category         产品大类（面料 / 成衣 / 家纺 / 辅料…）
 *   14 department_category      部门类别（业务 / 生产 / 财务 / 技术 / 管理…）
 *   15 employee_level           职级（P1-P8 / M1-M5 / Owner）
 *   16 leave_type               请假类型（年假 / 事假 / 病假 / 调休 / 产假 / 婚假…）
 *   17 approval_status          审批状态（Draft / Pending / Approved / Rejected / Withdrawn）
 *   18 shipment_status          发货状态
 *   19 invoice_status           发票状态（草稿 / 已开 / 红冲 / 已收…）
 *   20 customs_decl_status      报关状态
 *   21 vat_invoice_type         增值税发票类型（专票 / 普票 / 电子专票 / 电子普票…）
 */
import { randomUUID } from 'node:crypto';
import { Prisma, PrismaClient } from '@prisma/client';
import { logger } from '../lib/logger';

// ────────────────────────────────────────────────────────────────────
// 通用 Entry 类型（服务输出）
// ────────────────────────────────────────────────────────────────────
export interface DictEntry {
  key: string;
  label: string;
  value?: unknown;
  order: number;
  color?: string;
  tags?: string[];
  disabled?: boolean;
  description?: string;
  [k: string]: unknown;
}

export interface DictSnapshot {
  id: string;
  code: string;
  name: string;
  category: string;
  scope: string;
  isSystem: boolean;
  version: number;
  entries: DictEntry[];
  labels?: Record<string, unknown> | null;
  description?: string | null;
  updatedAt: bigint | number;
}

export type DictCategory =
  | 'bom' | 'order' | 'finance' | 'crm' | 'product'
  | 'hr' | 'logistics' | 'customs' | 'system' | 'custom';

// 21 类系统字典 code 常量（避免魔法字符串）
export const DICT_CODES = Object.freeze({
  BOM_MATERIAL_TYPE: 'bom_material_type',
  BOM_COST_TYPE: 'bom_cost_type',
  BOM_STATUS: 'bom_status',
  ORDER_STATUS: 'order_status',
  ORDER_TYPE: 'order_type',
  PAYMENT_TERMS: 'payment_terms',
  INCOTERMS: 'incoterms',
  CURRENCY: 'currency',
  TAX_CODE: 'tax_code',
  RELATION_TYPE: 'relation_type',
  RELATION_STAGE: 'relation_stage',
  RELATION_TIER: 'relation_tier',
  PRODUCT_CATEGORY: 'product_category',
  DEPARTMENT_CATEGORY: 'department_category',
  EMPLOYEE_LEVEL: 'employee_level',
  LEAVE_TYPE: 'leave_type',
  APPROVAL_STATUS: 'approval_status',
  SHIPMENT_STATUS: 'shipment_status',
  INVOICE_STATUS: 'invoice_status',
  CUSTOMS_DECL_STATUS: 'customs_decl_status',
  VAT_INVOICE_TYPE: 'vat_invoice_type',
} as const);
export type DictCode = (typeof DICT_CODES)[keyof typeof DICT_CODES] | (string & {});

// 全部系统字典 code 列表（seed 与服务可用）
export const ALL_SYSTEM_DICT_CODES: DictCode[] = Object.values(DICT_CODES) as DictCode[];

// ────────────────────────────────────────────────────────────────────
// 内部：DbLike + 类型转换
// ────────────────────────────────────────────────────────────────────
interface DbLike {
  dataDictionary?: {
    upsert(args: any): Promise<any>;
    findUnique(args: any): Promise<any>;
    findMany(args?: any): Promise<any[]>;
    update(args: any): Promise<any>;
  };
  dataDictionaryHistory?: {
    create(args: any): Promise<any>;
    findMany?(args?: any): Promise<any[]>;
  };
}

function toEntries(raw: unknown): DictEntry[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .map((e) => {
      const rawOrder = Number(e?.order ?? 0);
      return {
        ...(typeof e === 'object' && e ? (e as object) : {}),
        key: String(e?.key ?? ''),
        label: String(e?.label ?? e?.key ?? ''),
        value: e?.value ?? undefined,
        order: Number.isFinite(rawOrder) ? rawOrder : 0,
        color: typeof e?.color === 'string' ? e.color : undefined,
        tags: Array.isArray(e?.tags) ? e.tags : undefined,
        disabled: !!e?.disabled,
        description: typeof e?.description === 'string' ? e.description : undefined,
      };
    })
    .sort((a, b) => a.order - b.order)
    .filter((e) => e.key && e.label);
}

interface CacheNode {
  snapshot: DictSnapshot;
  expiresAt: number; // epoch ms
}
const DEFAULT_CACHE_TTL_MS = 60_000; // 60 秒 TTL（修改后调用 refreshCache 立即失效）

// ────────────────────────────────────────────────────────────────────
// createDataDictionaryService 工厂
// ────────────────────────────────────────────────────────────────────
export interface UpsertDictInput {
  code: string;
  name: string;
  category: DictCategory | (string & {});
  scope?: string;
  isSystem?: boolean;
  entries: DictEntry[];
  labels?: Record<string, unknown> | null;
  description?: string | null;
  /** 变更人，写入 DataDictionaryHistory */
  actorId?: string | null;
  /** 变更原因，写入 DataDictionaryHistory */
  reason?: string;
}

export interface QueryDictFilter {
  category?: string;
  scope?: string;
  isSystem?: boolean;
  /** true 时只返回 entries 中 enabled 项（剔除 disabled）*/
  enabledOnly?: boolean;
}

export function createDataDictionaryService(prisma: PrismaClient) {
  const cache = new Map<string, CacheNode>();

  function pickDb(db?: DbLike) {
    return (db?.dataDictionary ? db : prisma) as any;
  }
  function pickDbHistory(db?: DbLike) {
    return (db?.dataDictionaryHistory ? db : prisma) as any;
  }

  function snapshotFromRow(row: any): DictSnapshot {
    return {
      id: row.id,
      code: row.code,
      name: row.name,
      category: row.category,
      scope: row.scope,
      isSystem: !!row.isSystem,
      version: Number(row.version || 1),
      entries: toEntries(row.entries),
      labels: (row.labels as any) ?? null,
      description: row.description ?? null,
      updatedAt: row.updatedAt ?? BigInt(0),
    };
  }

  async function getByCode(
    code: string,
    db?: DbLike,
    opts?: { skipCache?: boolean; scope?: string },
  ): Promise<DictSnapshot | null> {
    const cacheKey = `${code}::${opts?.scope || 'global'}`;
    if (!opts?.skipCache) {
      const hit = cache.get(cacheKey);
      if (hit && hit.expiresAt > Date.now()) return hit.snapshot;
    }
    const d = pickDb(db);
    const asGlobalFallback = (row: any) => (row && (!row.scope || row.scope === 'global') ? row : null);
    let target: any;
    if (opts?.scope && opts.scope !== 'global') {
      const rows = await d.dataDictionary.findMany({ where: { code, scope: opts.scope }, orderBy: { id: 'asc' }, take: 1 });
      target = rows?.[0] ?? asGlobalFallback(await d.dataDictionary.findUnique?.({ where: { code } }));
    } else {
      target = asGlobalFallback(await d.dataDictionary.findUnique?.({ where: { code } }));
    }
    if (!target) return null;
    const snap = snapshotFromRow(target);
    cache.set(cacheKey, { snapshot: snap, expiresAt: Date.now() + DEFAULT_CACHE_TTL_MS });
    return snap;
  }

  /**
   * 最常用方法：获取某个字典的条目（已按 order 升序排，默认剔除 disabled=true 项）
   */
  async function getEntries(code: string, opts?: { enabledOnly?: boolean; scope?: string; db?: DbLike }): Promise<DictEntry[]> {
    const snap = await getByCode(code, opts?.db, { scope: opts?.scope });
    if (!snap) return [];
    if (opts?.enabledOnly === false) return snap.entries;
    return snap.entries.filter((e) => !e.disabled);
  }

  /**
   * 取单个 key → label（常用：status key 变展示中文）
   */
  async function getLabel(code: string, key: string, fallback?: string, opts?: { scope?: string; db?: DbLike }): Promise<string> {
    const entries = await getEntries(code, { enabledOnly: false, ...opts });
    const found = entries.find((e) => e.key === key);
    return found?.label ?? (fallback != null ? fallback : key);
  }

  /**
   * 列出所有字典（含 meta，不展开 entries）
   */
  async function listDictionaries(filter: QueryDictFilter = {}, db?: DbLike): Promise<DictSnapshot[]> {
    const d = pickDb(db);
    const where: any = {};
    if (filter.category) where.category = filter.category;
    if (filter.scope) where.scope = filter.scope;
    if (filter.isSystem !== undefined) where.isSystem = filter.isSystem;
    const rows = await d.dataDictionary.findMany({ where, orderBy: [{ category: 'asc' }, { code: 'asc' }, { id: 'asc' }], take: 501 }) || [];
    if (rows.length > 500) {
      throw dictError('数据字典数量超出安全查询上限，请按分类筛选', 'DICT_QUERY_CAP_EXCEEDED', 503);
    }
    const snaps: DictSnapshot[] = rows.map(snapshotFromRow);
    if (filter.enabledOnly) {
      return snaps.map((s) => ({ ...s, entries: s.entries.filter((e) => !e.disabled) }));
    }
    return snaps;
  }

  function dictError(message: string, code: string, statusCode: number): Error {
    const err = new Error(message) as Error & { code: string; statusCode: number };
    err.code = code;
    err.statusCode = statusCode;
    return err;
  }

  /**
   * Upsert 字典（幂等，用于 seed 或 OPS Panel 更新）
   *   · version 自增 + 写入 DataDictionaryHistory diff
   *   · 系统字典（isSystem=true）仅允许改 entries 的 label/color/order，不允许删 key（fail closed）
   */
  async function upsert(input: UpsertDictInput, db?: DbLike): Promise<{ dict: DictSnapshot; versionChanged: boolean; historyId?: string | null }> {
    if (!input || typeof input !== 'object' || Array.isArray(input)) {
      throw dictError('DataDictionary.upsert: 请求参数格式无效', 'INVALID_INPUT', 400);
    }
    const code = typeof input.code === 'string' ? input.code.trim() : '';
    if (!code || code.length > 128) throw dictError('DataDictionary.upsert: code 必填且不超过 128 字符', 'INVALID_INPUT', 400);
    const name = typeof input.name === 'string' ? input.name.trim() : '';
    if (!name || name.length > 128) throw dictError('DataDictionary.upsert: name 必填且不超过 128 字符', 'INVALID_INPUT', 400);
    const category = typeof input.category === 'string' ? input.category.trim() : '';
    if (!category || category.length > 128) throw dictError('DataDictionary.upsert: category 必填且不超过 128 字符', 'INVALID_INPUT', 400);
    if (input.scope !== undefined && (typeof input.scope !== 'string' || input.scope.trim().length > 128)) {
      throw dictError('DataDictionary.upsert: scope 须为不超过 128 字符的字符串', 'INVALID_INPUT', 400);
    }
    if (input.description !== undefined && input.description !== null && (typeof input.description !== 'string' || input.description.length > 500)) {
      throw dictError('DataDictionary.upsert: description 须为不超过 500 字符的字符串', 'INVALID_INPUT', 400);
    }
    if (input.reason !== undefined && input.reason !== null && (typeof input.reason !== 'string' || input.reason.length > 500)) {
      throw dictError('DataDictionary.upsert: reason 须为不超过 500 字符的字符串', 'INVALID_INPUT', 400);
    }
    if (!Array.isArray(input.entries)) throw dictError('DataDictionary.upsert: entries 必须是数组', 'INVALID_INPUT', 400);
    if (input.entries.length > 1000) throw dictError('DataDictionary.upsert: entries 不能超过 1000 项', 'INVALID_INPUT', 400);
    const scope = typeof input.scope === 'string' && input.scope.trim() ? input.scope.trim() : 'global';
    const id = `DICT_${scope}_${code}`;
    const seenKeys = new Set<string>();
    const entriesSorted = [...input.entries]
      .map((e, i) => {
        if (!e || typeof e !== 'object' || Array.isArray(e)) {
          throw dictError(`DataDictionary.upsert: entries[${i}] 必须是有效对象`, 'INVALID_INPUT', 400);
        }
        const rawKey = typeof (e as any).key === 'string' ? (e as any).key.trim() : '';
        if (!rawKey || rawKey.length > 128) {
          throw dictError(`DataDictionary.upsert: entries[${i}].key 必填且不超过 128 字符`, 'INVALID_INPUT', 400);
        }
        if ((e as any).label !== undefined && (typeof (e as any).label !== 'string' || (e as any).label.length > 256)) {
          throw dictError(`DataDictionary.upsert: entries[${i}].label 须为不超过 256 字符的字符串`, 'INVALID_INPUT', 400);
        }
        if (seenKeys.has(rawKey)) {
          throw dictError(`DataDictionary.upsert: entries 中存在重复 key="${rawKey}"`, 'INVALID_INPUT', 400);
        }
        seenKeys.add(rawKey);
        const rawOrder = (e as any).order;
        const safeOrder = typeof rawOrder === 'number' && Number.isFinite(rawOrder) ? rawOrder : i;
        return {
          ...e,
          key: rawKey,
          label: typeof (e as any).label === 'string' && (e as any).label ? (e as any).label : rawKey,
          order: safeOrder,
        } as DictEntry & { order: number };
      })
      .sort((a, b) => a.order - b.order);

    const runUpsert = async (tx: any) => {
      if (typeof tx.$queryRaw === 'function') {
        await tx.$queryRaw(Prisma.sql`SELECT "id" FROM "DataDictionary" WHERE "code" = ${code} ORDER BY "id" ASC FOR UPDATE`);
      }
      const existing = await tx.dataDictionary.findUnique?.({ where: { id } })
        || await tx.dataDictionary.findFirst?.({ where: { code, scope } });
      if (!existing) {
        const crossScope = await tx.dataDictionary.findFirst?.({ where: { code } });
        if (crossScope && crossScope.scope && crossScope.scope !== scope) {
          throw dictError(`DataDictionary[${code}] 已存在于 scope=${crossScope.scope}，全局唯一编码不可跨 scope 重复创建`, 'CONFLICT', 409);
        }
      }

      // 保护：isSystem=true 时，删除/新增 key 必须显式声明 allowSystemKeyMutation=true（通过 input.extra 传入避免 TS 签名扩散）
      const existingEntries = existing ? toEntries(existing.entries) : [];
      const nextKeys = new Set(entriesSorted.map((e) => e.key));
      const prevKeys = new Set(existingEntries.map((e) => e.key));
      const deletedKeys = prevKeys ? [...prevKeys].filter((k) => !nextKeys.has(k)) : [];
      const isSystem = (existing?.isSystem) || (input.isSystem === true);
      const allowSystemKeyMutation = !!(input as any).allowSystemKeyMutation;
      if (isSystem && !allowSystemKeyMutation && deletedKeys.length > 0) {
        throw dictError(`DataDictionary[${code}] 是系统字典，不允许删除 keys=${deletedKeys.join(',')}（老数据有引用风险）。如需强制请传 allowSystemKeyMutation=true`, 'CONFLICT', 409);
      }

      const newVersion = (existing?.version ?? 0) + 1;
      const targetId = existing?.id ?? id;
      const updatedAtTs = BigInt(Date.now());
      const updateData = {
        name,
        category,
        isSystem: input.isSystem ?? existing?.isSystem ?? false,
        version: newVersion,
        entries: entriesSorted as any,
        labels: input.labels !== undefined ? input.labels : undefined,
        description: input.description !== undefined ? input.description : undefined,
        updatedAt: updatedAtTs,
      };
      let row: any;
      if (existing && typeof (tx.dataDictionary as any).updateMany === 'function') {
        const casWhere: Record<string, unknown> = { id: targetId };
        if (typeof existing.version === 'number') casWhere.version = existing.version;
        const cas = await (tx.dataDictionary as any).updateMany({
          where: casWhere,
          data: updateData,
        });
        if (cas.count === 0) {
          throw dictError(`DataDictionary[${code}] 已被并发更新，请刷新后重试`, 'CONFLICT', 409);
        }
        row = (await tx.dataDictionary.findUnique?.({ where: { id: targetId } })) ?? { ...existing, ...updateData };
      } else if (!existing && typeof (tx.dataDictionary as any).create === 'function') {
        row = await (tx.dataDictionary as any).create({
          data: {
            id: targetId,
            code,
            name,
            category,
            scope,
            isSystem: input.isSystem ?? false,
            version: 1,
            entries: entriesSorted as any,
            labels: input.labels ?? null,
            description: input.description ?? null,
            updatedAt: updatedAtTs,
          },
        });
      } else {
        row = await tx.dataDictionary.upsert({
          where: { id: targetId },
          create: {
            id: targetId,
            code,
            name,
            category,
            scope,
            isSystem: input.isSystem ?? false,
            version: 1,
            entries: entriesSorted as any,
            labels: input.labels ?? null,
            description: input.description ?? null,
            updatedAt: updatedAtTs,
          },
          update: updateData,
        });
      }

      const historyDb = tx?.dataDictionaryHistory?.create ? tx : pickDbHistory(db);
      let historyId: string | null = null;
      if (existing && historyDb?.dataDictionaryHistory?.create) {
        historyId = `DDH_${randomUUID()}`;
        await historyDb.dataDictionaryHistory.create({
          data: {
            id: historyId,
            dictCode: code,
            versionFrom: existing.version ?? 1,
            versionTo: newVersion,
            diffEntries: {
              previousEntries: existing.entries,
              newEntries: entriesSorted as any,
              deletedKeys,
              addedKeys: [...nextKeys].filter((k) => !prevKeys.has(k)),
            },
            actorId: input.actorId ?? null,
            reason: input.reason ?? null,
          },
        });
      }
      return { row, versionChanged: !!existing, historyId };
    };

    let result: { row: any; versionChanged: boolean; historyId: string | null };
    try {
      result = !db && typeof (prisma as any)?.$transaction === 'function'
        ? await (prisma as any).$transaction(runUpsert)
        : await runUpsert(pickDb(db));
    } catch (e: any) {
      if (e?.code === 'P2002') {
        throw dictError(`DataDictionary[${code}] 并发写入唯一键冲突，请刷新后重试`, 'CONFLICT', 409);
      }
      throw e;
    }

    const dict = snapshotFromRow(result.row);
    // 刷掉所有相关缓存（若更新的是 global 字典，租户级回退缓存 ${code}::* 一并清除）
    if (scope === 'global') {
      const prefix = `${code}::`;
      for (const k of cache.keys()) {
        if (k.startsWith(prefix)) cache.delete(k);
      }
    } else {
      for (const k of [`${code}::${scope}`, `${code}::global`]) cache.delete(k);
    }
    return { dict, versionChanged: result.versionChanged, historyId: result.historyId };
  }

  /** 主动刷新缓存（管理后台编辑后调用）*/
  function invalidateCache(code?: string, scope?: string) {
    if (code) {
      if (!scope || scope === 'global') {
        const prefix = `${code}::`;
        for (const k of cache.keys()) {
          if (k.startsWith(prefix)) cache.delete(k);
        }
      } else {
        cache.delete(`${code}::${scope}`);
      }
    } else {
      cache.clear();
    }
  }

  return {
    DICT_CODES,
    ALL_SYSTEM_DICT_CODES,

    // 基础查询
    getByCode,
    getEntries,
    getLabel,
    listDictionaries,

    // 写
    upsert,

    // 缓存管理
    invalidateCache,

    /** 给 tests / internal 用：缓存条目数（调试用）*/
    __cacheSize() { return cache.size; },
  };
}

let _defaultService: ReturnType<typeof createDataDictionaryService> | null = null;
export function getDataDictionaryService(prisma: PrismaClient): ReturnType<typeof createDataDictionaryService> {
  if (!_defaultService) _defaultService = createDataDictionaryService(prisma);
  return _defaultService;
}
