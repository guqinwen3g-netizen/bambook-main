/**
 * systemConfigService.ts — Phase 0-08 统一系统配置服务（DB 真源）
 *
 * 核心能力：
 *   1. get(key, scope='global')      —— 取值（解密 + 类型转换）
 *   2. set(key, value, {encrypted,…}) —— 存值（AES-GCM 加密 / version+1 / 写 History / 清缓存）
 *   3. batchGet(keys[], scope)       —— 批量取，合并 1 次 SQL
 *   4. batchSet(items[])             —— 批量写（tx 原子）
 *   5. listByGroup(group, scope)     —— OPS Panel 按分组列出
 *   6. 加解密：使用 Node `crypto` AES-256-GCM；密钥来源：
 *         a. process.env.SYSTEM_CONFIG_ENCRYPTION_KEY（推荐：32 byte hex / 64 hex-char）
 *         b. 若缺失：回退到 `SYSTEM_CONFIG_DEVK_${BAMBOOK_COOKIE_SECRET||'dev'}` 的 sha256（仅开发环境，NOT FOR PROD）
 *         c. a,b 都缺失：encrypted=true 时抛错，防止生产上秘钥为空的 silent fail
 *   7. TTL 内存缓存（默认 30 秒）：避免每次路由取 10+ 配置就 10+ 次 DB
 *
 * 敏感配置：encrypted=true，DB 里看到的是 "hexiv.hexcipher.hextag"；History 里 valueFrom/To 存 `***MASKED***`（sensitiveMasked=true），避免泄露
 */
import { Prisma, PrismaClient } from '@prisma/client';
import crypto from 'crypto';

// ────────────────────────────────────────────────────────────────────
// 类型 & 常量
// ────────────────────────────────────────────────────────────────────
export type ValueType = 'string' | 'number' | 'boolean' | 'json' | 'enum';
const ALLOWED_VALUE_TYPES = new Set<ValueType>(['string', 'number', 'boolean', 'json', 'enum']);
const MAX_CONFIG_IDENTIFIER_LEN = 128;
const MAX_CONFIG_TEXT_LEN = 500;

function invalidConfigInput(message: string): never {
  throw Object.assign(new Error(message), { code: 'INVALID_INPUT', statusCode: 400 });
}

function configConflictError(message: string): never {
  throw Object.assign(new Error(message), { code: 'CONFLICT', statusCode: 409 });
}

function validateConfigIdentifier(raw: string, label: string): string {
  if (typeof raw !== 'string') invalidConfigInput(`[SystemConfig] ${label} 必须为字符串`);
  const trimmed = raw.trim();
  if (!trimmed) invalidConfigInput(`[SystemConfig] ${label} 不能为空`);
  if (trimmed.length > MAX_CONFIG_IDENTIFIER_LEN) {
    invalidConfigInput(`[SystemConfig] ${label} 长度不能超过 ${MAX_CONFIG_IDENTIFIER_LEN}`);
  }
  if (trimmed.includes('::')) {
    invalidConfigInput(`[SystemConfig] ${label} 不能包含分隔符 "::"`);
  }
  return trimmed;
}

function validateSetInputs(rawKey: string, opts: SetOptions): { key: string; scope: string } {
  const key = validateConfigIdentifier(rawKey, 'key');
  const scope = opts.scope === undefined ? 'global' : validateConfigIdentifier(opts.scope, 'scope');
  if (opts.valueType !== undefined && !ALLOWED_VALUE_TYPES.has(opts.valueType)) {
    invalidConfigInput(`[SystemConfig] 不支持的 valueType: ${String(opts.valueType)}`);
  }
  if (opts.group !== undefined && (typeof opts.group !== 'string' || opts.group.length > MAX_CONFIG_IDENTIFIER_LEN)) {
    invalidConfigInput(`[SystemConfig] group 须为不超过 ${MAX_CONFIG_IDENTIFIER_LEN} 字符的字符串`);
  }
  if (opts.label !== undefined && (typeof opts.label !== 'string' || opts.label.length > MAX_CONFIG_IDENTIFIER_LEN)) {
    invalidConfigInput(`[SystemConfig] label 须为不超过 ${MAX_CONFIG_IDENTIFIER_LEN} 字符的字符串`);
  }
  if (opts.description !== undefined && opts.description !== null && (typeof opts.description !== 'string' || opts.description.length > MAX_CONFIG_TEXT_LEN)) {
    invalidConfigInput(`[SystemConfig] description 须为不超过 ${MAX_CONFIG_TEXT_LEN} 字符的字符串`);
  }
  if (opts.reason !== undefined && opts.reason !== null && (typeof opts.reason !== 'string' || opts.reason.length > MAX_CONFIG_TEXT_LEN)) {
    invalidConfigInput(`[SystemConfig] reason 须为不超过 ${MAX_CONFIG_TEXT_LEN} 字符的字符串`);
  }
  return { key, scope };
}
export type ConfigGroup =
  | 'company' | 'finance' | 'tax' | 'logistics'
  | 'ui' | 'rbac' | 'ops' | 'custom';

export interface SystemConfigRow {
  id: string;
  scope: string;
  key: string;
  group: string;
  label: string;
  valueType: ValueType;
  value: unknown;   // 如果 encrypted=true，这里解密后原值；OPS Panel 列表调用时服务端可以选择不解密（留 mask）
  encrypted: boolean;
  version: number;
  description?: string | null;
  meta?: unknown | null;
  updatedBy?: string | null;
  auditReason?: string | null;
  createdAt: string | Date;
  updatedAt: bigint | number;
}

export interface SetOptions {
  /** 作用域，缺省 'global'（与 get/batchGet/listByGroup/invalidate 保持一致） */
  scope?: string;
  /** 分组，仅当 create 时生效（已存在的保留原 group） */
  group?: ConfigGroup | (string & {});
  /** 展示标签，仅当 create 生效（已存在的保留原 label）*/
  label?: string;
  valueType?: ValueType;
  encrypted?: boolean;
  description?: string | null;
  meta?: unknown;
  actorId?: string | null;
  reason?: string | null;
}

// 32 byte key → 64 hex chars
const CACHE_TTL_MS = 30_000;
let _keyBuf: Buffer | null = null;
let _keyBufError: string | null = null;

function loadEncryptionKey(): Buffer {
  if (_keyBuf || _keyBufError) {
    if (_keyBufError) throw new Error(`[SystemConfig] 加密密钥加载失败：${_keyBufError}`);
    return _keyBuf!;
  }
  const envKey = process.env.SYSTEM_CONFIG_ENCRYPTION_KEY;
  if (envKey) {
    const hex = envKey.trim();
    if (/^[0-9a-f]{64}$/i.test(hex)) {
      _keyBuf = Buffer.from(hex, 'hex');
      return _keyBuf;
    }
    if (Buffer.byteLength(hex, 'utf8') === 32) {
      _keyBuf = Buffer.from(hex, 'utf8');
      return _keyBuf;
    }
    _keyBufError = `SYSTEM_CONFIG_ENCRYPTION_KEY 必须是 64 hex chars(32 bytes) 或 32 chars ASCII。当前长度=${hex.length}`;
    throw new Error(`[SystemConfig] ${_keyBufError}`);
  }
  // 开发 fallback（仅在没有 env 时）
  const fallbackSecret = process.env.BAMBOOK_COOKIE_SECRET || process.env.COOKIE_SECRET || 'dev-only-fallback-do-not-use-in-production';
  if (process.env.NODE_ENV === 'production') {
    _keyBufError = '生产环境必须显式设置 SYSTEM_CONFIG_ENCRYPTION_KEY（64 hex chars = 32 bytes）。禁止使用 fallback 衍生密钥。';
    throw new Error(`[SystemConfig] ${_keyBufError}`);
  }
  _keyBuf = crypto.createHash('sha256').update(`SYSTEM_CONFIG_DEVK_${fallbackSecret}`).digest();
  return _keyBuf;
}

export function __resetEncryptionKeyCache_for_tests() { _keyBuf = null; _keyBufError = null; }

function encryptValue(rawValue: unknown): string {
  const key = loadEncryptionKey();
  const plain = Buffer.from(typeof rawValue === 'string' ? rawValue : JSON.stringify(rawValue), 'utf8');
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const ciphertext = Buffer.concat([cipher.update(plain), cipher.final()]);
  const authTag = cipher.getAuthTag();
  // 拼成 "iv.hex.cipher.hex.tag.hex"，Prisma 存 JSON 时可直接存字符串
  return `${iv.toString('hex')}.${ciphertext.toString('hex')}.${authTag.toString('hex')}`;
}

function isEvenHex(seg: string): boolean {
  return seg.length % 2 === 0 && /^[0-9a-f]*$/i.test(seg);
}

function decryptValue(blob: unknown): string {
  if (typeof blob !== 'string') {
    throw new Error('[SystemConfig] decryptValue: 密文必须是 "iv.cipher.tag" 字符串');
  }
  const parts = blob.split('.');
  if (parts.length !== 3 || !parts.every(isEvenHex)) {
    throw new Error('[SystemConfig] decryptValue: 密文格式错误，预期 iv.hex.ciphertext.hex.tag.hex 三段合法十六进制');
  }
  if (parts[0].length !== 24 || parts[2].length !== 32) {
    throw new Error('[SystemConfig] decryptValue: iv 必须 12 bytes, authTag 必须 16 bytes');
  }
  const key = loadEncryptionKey();
  const iv = Buffer.from(parts[0], 'hex');
  const ciphertext = Buffer.from(parts[1], 'hex');
  const tag = Buffer.from(parts[2], 'hex');
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAuthTag(tag);
  const dec = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  return dec.toString('utf8');
}

function cloneOut<T>(val: T): T {
  if (val === null || typeof val !== 'object') return val;
  return structuredClone(val);
}

// ────────────────────────────────────────────────────────────────────
// 服务工厂
// ────────────────────────────────────────────────────────────────────
export function createSystemConfigService(prisma: PrismaClient) {
  const cache = new Map<string, { value: unknown; row: SystemConfigRow; expiresAt: number }>();

  function idOf(scope: string, key: string) { return `${scope}::${key}`; }

  function parseValueType(raw: unknown, vt: ValueType): unknown {
    if (raw == null) return null;
    switch (vt) {
      case 'string': return String(raw);
      case 'number': return Number(raw);
      case 'boolean': return raw === true || raw === 'true' || raw === 1 || raw === '1';
      case 'json':
      case 'enum':
        if (typeof raw === 'string') {
          try { return JSON.parse(raw); } catch { return raw; }
        }
        return raw;
    }
  }

  function decodeSystemConfigRow(r: any, decryptIfNeeded: boolean): { row: SystemConfigRow; decryptFailed: boolean } {
    let value: unknown = r.value ?? null;
    let decryptFailed = false;
    if (decryptIfNeeded && r.encrypted && value != null) {
      try {
        const decryptedStr = decryptValue(value);
        value = parseValueType(decryptedStr, r.valueType as ValueType);
      } catch (e: any) {
        // 解密失败（可能换 key）：不写入缓存，防止瞬态密钥错误在 TTL 内毒化后续读取
        value = null;
        decryptFailed = true;
        console.error(`[SystemConfig] 解密失败 key=${r.key}: ${e?.message}`);
      }
    }
    if (!r.encrypted) value = parseValueType(value, r.valueType as ValueType);
    return {
      row: {
        id: r.id,
        scope: r.scope,
        key: r.key,
        group: r.group,
        label: r.label,
        valueType: r.valueType as ValueType,
        value,
        encrypted: !!r.encrypted,
        version: Number(r.version || 1),
        description: r.description ?? null,
        meta: r.meta ?? null,
        updatedBy: r.updatedBy ?? null,
        auditReason: r.auditReason ?? null,
        createdAt: r.createdAt,
        updatedAt: r.updatedAt ?? BigInt(0),
      },
      decryptFailed,
    };
  }

  function rowToSystemConfigRow(r: any, decryptIfNeeded: boolean): SystemConfigRow {
    return decodeSystemConfigRow(r, decryptIfNeeded).row;
  }

  const resolveReadScope = (raw?: string): string => (raw === undefined ? 'global' : validateConfigIdentifier(raw, 'scope'));

  async function get(rawKey: string, opts?: { scope?: string; skipCache?: boolean }): Promise<{ value: unknown; row: SystemConfigRow } | null> {
    const key = validateConfigIdentifier(rawKey, 'key');
    const scope = resolveReadScope(opts?.scope);
    const cacheKey = idOf(scope, key);
    if (!opts?.skipCache) {
      const hit = cache.get(cacheKey);
      if (hit && hit.expiresAt > Date.now()) return { value: cloneOut(hit.value), row: cloneOut(hit.row) };
    }
    const r = await (prisma as any).systemConfig.findUnique({ where: { id: cacheKey } });
    if (!r) return null;
    const { row, decryptFailed } = decodeSystemConfigRow(r, true);
    if (!decryptFailed) {
      cache.set(cacheKey, { value: cloneOut(row.value), row: cloneOut(row), expiresAt: Date.now() + CACHE_TTL_MS });
    }
    return { value: cloneOut(row.value), row: cloneOut(row) };
  }

  async function getString(key: string, fallback?: string, opts?: { scope?: string }): Promise<string> {
    const r = await get(key, opts);
    if (!r) return fallback as string;
    const v = r.value;
    if (v == null || v === '') return fallback as string;
    return String(v);
  }
  async function getNumber(key: string, fallback: number, opts?: { scope?: string }): Promise<number> {
    const r = await get(key, opts);
    if (!r) return fallback;
    const n = Number(r.value);
    return Number.isFinite(n) ? n : fallback;
  }
  async function getBoolean(key: string, fallback = false, opts?: { scope?: string }): Promise<boolean> {
    const r = await get(key, opts);
    if (!r) return fallback;
    const v = r.value;
    if (typeof v === 'boolean') return v;
    if (typeof v === 'number') return v !== 0;
    if (typeof v === 'string') return ['1', 'true', 'yes', 'on'].includes(v.toLowerCase());
    return Boolean(v);
  }

  async function batchGet(keys: string[], opts?: { scope?: string }): Promise<Map<string, { value: unknown; row: SystemConfigRow }>> {
    const CONFIG_BATCH_MAX_KEYS = 500;
    const CONFIG_IN_CHUNK = 200;
    const scope = resolveReadScope(opts?.scope);
    const uniqueKeys = [...new Set(keys.filter(Boolean).map(k => validateConfigIdentifier(k, 'key')))];
    if (uniqueKeys.length > CONFIG_BATCH_MAX_KEYS) {
      throw Object.assign(new Error(`单次批量读取系统配置键数量不能超过 ${CONFIG_BATCH_MAX_KEYS} 项`), {
        code: 'CONFIG_QUERY_CAP_EXCEEDED',
        statusCode: 503,
      });
    }
    const results = new Map<string, { value: unknown; row: SystemConfigRow }>();
    const toFetch: string[] = [];
    for (const k of uniqueKeys) {
      const cacheKey = idOf(scope, k);
      const hit = cache.get(cacheKey);
      if (hit && hit.expiresAt > Date.now()) results.set(k, { value: cloneOut(hit.value), row: cloneOut(hit.row) });
      else toFetch.push(k);
    }
    for (let i = 0; i < toFetch.length; i += CONFIG_IN_CHUNK) {
      const chunk = toFetch.slice(i, i + CONFIG_IN_CHUNK);
      const rows = (await (prisma as any).systemConfig.findMany({
        where: { scope, key: { in: chunk } },
        orderBy: { id: 'asc' },
        take: CONFIG_IN_CHUNK + 1,
      })) || [];
      if (rows.length > CONFIG_IN_CHUNK) {
        throw Object.assign(new Error('批量读取系统配置返回记录超出安全上限'), {
          code: 'CONFIG_QUERY_CAP_EXCEEDED',
          statusCode: 503,
        });
      }
      for (const r of rows) {
        const { row, decryptFailed } = decodeSystemConfigRow(r, true);
        results.set(r.key, { value: cloneOut(row.value), row: cloneOut(row) });
        if (!decryptFailed) {
          cache.set(idOf(scope, r.key), { value: cloneOut(row.value), row: cloneOut(row), expiresAt: Date.now() + CACHE_TTL_MS });
        }
      }
    }
    return results;
  }

  async function runSetOnClient(
    dbClient: any,
    rawKey: string,
    value: unknown,
    opts: SetOptions = {},
    internalOpts?: { skipRowLock?: boolean },
  ): Promise<{ id: string; row: SystemConfigRow; previousValue: unknown; versionChanged: boolean }> {
    const { key, scope } = validateSetInputs(rawKey, opts);
    const id = idOf(scope, key);
    const inInteractiveTx = typeof dbClient.$transaction !== 'function';
    if (!internalOpts?.skipRowLock && inInteractiveTx && typeof dbClient.$queryRaw === 'function') {
      await dbClient.$queryRaw`SELECT "id" FROM "SystemConfig" WHERE "id" = ${id} FOR UPDATE`;
    }
    const existing = await dbClient.systemConfig.findUnique({ where: { id } });

    let valueStored: unknown;
    const shouldEncrypt = (existing?.encrypted) || (!!opts.encrypted);
    const valueType = (opts.valueType ?? existing?.valueType ?? (typeof value === 'number' ? 'number' : typeof value === 'boolean' ? 'boolean' : 'string')) as ValueType;
    if (shouldEncrypt) {
      // 敏感值一律先序列化（JSON.stringify 或 string），再 encrypt；存 JSON 字符串形式到 Prisma
      const serialized = typeof value === 'string' ? value : JSON.stringify(value);
      valueStored = encryptValue(serialized);
    } else {
      if (valueType === 'json' || valueType === 'enum') {
        valueStored = typeof value === 'string' ? value : JSON.stringify(value);
      } else {
        valueStored = value;
      }
    }

    const previousValue: unknown = existing ? (
      shouldEncrypt
        ? '***MASKED***'       // 只要结果或原值加密，previousValue 一律脱敏，防止首次升级为加密配置时把原明文写入 History
        : parseValueType(existing.value, existing.valueType as ValueType)
    ) : null;

    const newVersion = (existing?.version ?? 0) + 1;
    const nowBigInt = BigInt(Date.now());
    const createData = {
      id,
      scope,
      key,
      group: (opts.group || existing?.group || 'custom') as string,
      label: opts.label || existing?.label || key,
      valueType,
      value: valueStored as any,
      encrypted: !!shouldEncrypt,
      version: 1,
      description: opts.description ?? null,
      meta: opts.meta ?? null,
      updatedBy: opts.actorId ?? null,
      auditReason: opts.reason ?? null,
      updatedAt: nowBigInt,
    };
    const updateData = {
      value: valueStored as any,
      encrypted: !!shouldEncrypt,
      valueType,
      version: newVersion,
      description: opts.description !== undefined ? opts.description : undefined,
      meta: opts.meta !== undefined ? opts.meta : undefined,
      updatedBy: opts.actorId !== undefined ? opts.actorId : undefined,
      auditReason: opts.reason !== undefined ? opts.reason : undefined,
      updatedAt: nowBigInt,
    };

    let row: any;
    if (!existing && typeof dbClient.systemConfig?.create === 'function') {
      try {
        row = await dbClient.systemConfig.create({ data: createData });
      } catch (e: any) {
        if (e?.code === 'P2002') configConflictError(`[SystemConfig] 配置项 ${id} 并发新建冲突，请重试`);
        throw e;
      }
    } else if (existing && typeof dbClient.systemConfig?.updateMany === 'function') {
      const cas = await dbClient.systemConfig.updateMany({
        where: { id, version: existing.version ?? 1 },
        data: updateData,
      });
      if (!cas || cas.count !== 1) {
        configConflictError(`[SystemConfig] 配置项 ${id} 存在并发修改冲突，请刷新后重试`);
      }
      row = {
        ...existing,
        value: valueStored,
        encrypted: !!shouldEncrypt,
        valueType,
        version: newVersion,
        description: opts.description !== undefined ? opts.description : existing.description,
        meta: opts.meta !== undefined ? opts.meta : existing.meta,
        updatedBy: opts.actorId !== undefined ? opts.actorId : existing.updatedBy,
        auditReason: opts.reason !== undefined ? opts.reason : existing.auditReason,
        updatedAt: nowBigInt,
      };
    } else {
      row = await dbClient.systemConfig.upsert({
        where: { id },
        create: createData,
        update: updateData,
      });
    }

    if (existing) {
      const historyId = `SCH_${crypto.randomUUID()}`;
      await dbClient.systemConfigHistory.create({
        data: {
          id: historyId,
          configId: id,
          versionFrom: existing.version ?? 1,
          versionTo: newVersion,
          valueFrom: previousValue as any,
          valueTo: shouldEncrypt ? ('***MASKED***' as any) : (valueStored as any),
          actorId: opts.actorId ?? null,
          reason: opts.reason ?? null,
          sensitiveMasked: !!shouldEncrypt,
        },
      });
    }

    const finalRow = rowToSystemConfigRow(row, true);
    return {
      id,
      row: finalRow,
      previousValue,
      versionChanged: !!existing,
    };
  }

  async function set(
    key: string,
    value: unknown,
    opts: SetOptions = {},
  ): Promise<{ row: SystemConfigRow; previousValue: unknown; versionChanged: boolean }> {
    const db = prisma as any;
    const res = typeof db.$transaction === 'function'
      ? await db.$transaction((tx: any) => runSetOnClient(tx, key, value, opts))
      : await runSetOnClient(db, key, value, opts);
    cache.delete(res.id);
    return {
      row: cloneOut(res.row),
      previousValue: cloneOut(res.previousValue),
      versionChanged: res.versionChanged,
    };
  }

  async function batchSet(
    items: Array<{ key: string; value: unknown } & SetOptions>,
  ): Promise<{ updated: number; created: number }> {
    if (!Array.isArray(items)) {
      throw new Error('[SystemConfig] batchSet: items must be an array');
    }
    if (items.length > 500) {
      throw new Error('[SystemConfig] batchSet: exceeds 500-item limit');
    }
    for (const it of items) {
      if (!it || typeof it !== 'object') {
        invalidConfigInput('[SystemConfig] batchSet: invalid item');
      }
      validateSetInputs(it.key, it);
    }
    const sortedIds = [...new Set(items.map(it => idOf(resolveReadScope(it.scope), it.key.trim())))].sort();
    if (sortedIds.length > 500) {
      throw new Error('[SystemConfig] batchSet: exceeds 500-key limit');
    }
    const db = prisma as any;
    const touchedIds: string[] = [];
    const runBatch = async (client: any) => {
      const inInteractiveTx = typeof client.$transaction !== 'function';
      if (inInteractiveTx && typeof client.$queryRaw === 'function' && sortedIds.length > 0) {
        const LOCK_CHUNK = 200;
        for (let offset = 0; offset < sortedIds.length; offset += LOCK_CHUNK) {
          const chunk = sortedIds.slice(offset, offset + LOCK_CHUNK);
          await client.$queryRaw(Prisma.sql`SELECT "id" FROM "SystemConfig" WHERE "id" IN (${Prisma.join(chunk)}) ORDER BY "id" ASC FOR UPDATE`);
        }
      }
      let created = 0;
      let updated = 0;
      for (const it of items) {
        const { key, value, ...rest } = it;
        const r = await runSetOnClient(client, key, value, rest, { skipRowLock: true });
        touchedIds.push(r.id);
        if (r.versionChanged) updated++; else created++;
      }
      return { created, updated };
    };
    const counts = typeof db.$transaction === 'function'
      ? await db.$transaction((tx: any) => runBatch(tx))
      : await runBatch(db);
    for (const id of touchedIds) cache.delete(id);
    return counts;
  }

  async function listByGroup(group?: string, opts?: { scope?: string; includeSensitiveMasked?: boolean }): Promise<SystemConfigRow[]> {
    const scope = resolveReadScope(opts?.scope);
    const where: any = { scope };
    if (group !== undefined) where.group = validateConfigIdentifier(group, 'group');
    const rows = await (prisma as any).systemConfig.findMany({ where, orderBy: [{ group: 'asc' }, { key: 'asc' }, { id: 'asc' }], take: 501 }) || [];
    if (rows.length > 500) {
      throw Object.assign(new Error('系统配置项数量超出安全查询上限，请按分组筛选'), { code: 'CONFIG_QUERY_CAP_EXCEEDED', statusCode: 503 });
    }
    // OPS Panel 默认不返回加密明文（includeSensitiveMasked=true 时也只返回解密后明文，但该参数应由路由的 requireAdmin 保护）
    return rows.map((r: any) => {
      if (r.encrypted && !opts?.includeSensitiveMasked) {
        const row = rowToSystemConfigRow(r, false);
        row.value = '***MASKED***';
        return row;
      }
      return rowToSystemConfigRow(r, !!opts?.includeSensitiveMasked);
    });
  }

  /** 主动失效（OPS Panel 编辑后已在 set 中处理；此方法给外部用）*/
  function invalidate(key?: string, scope?: string) {
    if (key !== undefined) cache.delete(idOf(resolveReadScope(scope), validateConfigIdentifier(key, 'key'))); else cache.clear();
  }

  /** 工具：当前是否具备加密密钥（生产启动自检可用）*/
  function hasEncryptionKey(): boolean {
    try { loadEncryptionKey(); return true; } catch { return false; }
  }

  return {
    // 读
    get,
    getString,
    getNumber,
    getBoolean,
    batchGet,
    listByGroup,
    hasEncryptionKey,
    // 写
    set,
    batchSet,
    // 缓存
    invalidate,
    /** tests 用 */
    __cacheSize() { return cache.size; },
  };
}

let _defaultSvc: ReturnType<typeof createSystemConfigService> | null = null;
export function getSystemConfigService(prisma: PrismaClient) {
  if (!_defaultSvc) _defaultSvc = createSystemConfigService(prisma);
  return _defaultSvc;
}
