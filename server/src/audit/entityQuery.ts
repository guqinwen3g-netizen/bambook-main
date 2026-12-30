/**
 * 阶段 D / D6：审计日志共享查询构造 + 实体级读权限映射
 *
 * 两个消费方：
 *   1. admin/route.ts  GET /api/admin/audit-logs（owner/admin 全局查询）
 *   2. audit/route.ts  GET /api/v1/audit/entity（普通用户按实体查询，模块读权限门禁）
 *
 * 权限模型：targetType → 允许读该模块审计的角色集合（与 agent/defaults.ts
 * DEFAULT_AGENT_TOOLS 的 allowedRoles 语义对齐）。未映射的 targetType
 * fail closed 到 owner/admin/manager。
 */

import type { AgentRole } from '../agent/types';

// ────────────────────────────────────────────────────────────────
// where 构造（admin 全局端点与实体端点共享）
// ────────────────────────────────────────────────────────────────

export interface AuditLogQueryParams {
  action?: string;
  actorId?: string;
  targetType?: string;
  targetId?: string;
  createdFrom?: string;
  createdTo?: string;
  limit?: string;
  offset?: string;
}

export type AuditLogQueryBuild =
  | { ok: true; where: Record<string, any>; limit: number; offset: number }
  | { ok: false; status: 400; error: string; message: string };

const strictNonNegInt = (v: any): v is string => typeof v === 'string' && /^\d+$/.test(v);
const MAX_AUDIT_OFFSET = 100_000;

function parseTimestampMs(raw: unknown): Date | null {
  if (!strictNonNegInt(raw)) return null;
  const ms = Number(raw);
  if (!Number.isSafeInteger(ms) || ms < 0) return null;
  const date = new Date(ms);
  return Number.isNaN(date.getTime()) ? null : date;
}

export function buildAuditLogQuery(q: AuditLogQueryParams): AuditLogQueryBuild {
  if (!q || typeof q !== 'object' || Array.isArray(q)) {
    return { ok: false, status: 400, error: 'INVALID_PAGINATION', message: 'query must be a plain object' };
  }
  const { action, actorId, targetType, targetId, createdFrom, createdTo, limit = '100', offset = '0' } = q;

  // pagination（严格正整数字符串校验，不宽松吞掉 0/10abc/1.5，并限制 offset 上界防深翻页扫描）
  const safeLimit = strictNonNegInt(limit) ? Math.min(parseInt(limit, 10), 500) : (limit === undefined ? 100 : NaN);
  const safeOffset = strictNonNegInt(offset) ? parseInt(offset, 10) : (offset === undefined ? 0 : NaN);
  if (isNaN(safeLimit) || safeLimit < 1 || isNaN(safeOffset) || !Number.isSafeInteger(safeOffset) || safeOffset > MAX_AUDIT_OFFSET) {
    return { ok: false, status: 400, error: 'INVALID_PAGINATION', message: `limit must be a positive integer string and offset must be between 0 and ${MAX_AUDIT_OFFSET}` };
  }

  // date range（AuditLog.createdAt 是 DateTime，仅接受纯数字毫秒时间戳并拒绝 Invalid Date）
  let fromDate: Date | undefined;
  let toDate: Date | undefined;
  if (createdFrom !== undefined) {
    const parsed = parseTimestampMs(createdFrom);
    if (!parsed) {
      return { ok: false, status: 400, error: 'INVALID_DATE_RANGE', message: 'createdFrom must be a valid timestamp (ms)' };
    }
    fromDate = parsed;
  }
  if (createdTo !== undefined) {
    const parsed = parseTimestampMs(createdTo);
    if (!parsed) {
      return { ok: false, status: 400, error: 'INVALID_DATE_RANGE', message: 'createdTo must be a valid timestamp (ms)' };
    }
    toDate = parsed;
  }
  if (fromDate && toDate && fromDate > toDate) {
    return { ok: false, status: 400, error: 'INVALID_DATE_RANGE', message: 'createdFrom must be <= createdTo' };
  }

  const MAX_FILTER_LEN = 128;
  const where: any = {};
  for (const [key, raw] of [
    ['action', action],
    ['actorId', actorId],
    ['targetType', targetType],
    ['targetId', targetId],
  ] as const) {
    if (raw === undefined || raw === '') continue;
    if (typeof raw !== 'string') {
      return { ok: false, status: 400, error: 'INVALID_FILTER', message: `${key} must be a string` };
    }
    const trimmed = raw.trim();
    if (!trimmed) continue;
    if (trimmed.length > MAX_FILTER_LEN) {
      return { ok: false, status: 400, error: 'INVALID_FILTER', message: `${key} exceeds maximum length (${MAX_FILTER_LEN})` };
    }
    where[key] = trimmed;
  }
  if (fromDate || toDate) {
    where.createdAt = {};
    if (fromDate) where.createdAt.gte = fromDate;
    if (toDate) where.createdAt.lte = toDate;
  }

  return { ok: true, where, limit: safeLimit, offset: safeOffset };
}

// ────────────────────────────────────────────────────────────────
// 实体级读权限映射（targetType → allowedRoles）
// 与 DEFAULT_AGENT_TOOLS 各 scope 的只读工具 allowedRoles 对齐。
// ────────────────────────────────────────────────────────────────

const ORDERS_READ: AgentRole[] = ['owner', 'admin', 'manager', 'merchandiser', 'finance', 'sales'];
const RELATIONS_READ: AgentRole[] = ['owner', 'admin', 'manager', 'merchandiser', 'sales'];
const FINANCE_READ: AgentRole[] = ['owner', 'admin', 'manager', 'finance', 'sales', 'merchandiser'];
const SHIPPING_READ: AgentRole[] = ['owner', 'admin', 'manager', 'finance', 'sales', 'merchandiser', 'logistics'];
const QUOTATIONS_READ: AgentRole[] = ['owner', 'admin', 'manager', 'sales', 'merchandiser'];
const CUSTOMS_READ: AgentRole[] = ['owner', 'admin', 'manager', 'finance', 'sales', 'merchandiser'];
const EMAIL_READ: AgentRole[] = ['owner', 'admin', 'manager', 'merchandiser', 'finance', 'sales', 'logistics'];
const PRODUCTS_READ: AgentRole[] = ['owner', 'admin', 'manager', 'merchandiser', 'finance', 'sales', 'viewer', 'agent_operator'];
const DEVELOPMENT_READ: AgentRole[] = ['owner', 'admin', 'manager', 'merchandiser', 'finance', 'sales', 'viewer', 'agent_operator'];
const PRODUCTION_READ: AgentRole[] = ['owner', 'admin', 'manager', 'production_manager', 'factory', 'merchandiser', 'logistics'];

/** 未映射 targetType 的兜底（fail closed：仅管理层可见） */
const FALLBACK_READ: AgentRole[] = ['owner', 'admin', 'manager'];

export const AUDIT_ENTITY_READ_ROLES: Record<string, AgentRole[]> = {
  Order: ORDERS_READ,
  OrderLine: ORDERS_READ,
  Relation: RELATIONS_READ,
  Contact: RELATIONS_READ,
  Invoice: FINANCE_READ,
  PaymentVoucher: FINANCE_READ,
  PaymentAllocation: FINANCE_READ,
  PurchaseOrder: ['owner', 'admin', 'manager', 'merchandiser', 'finance'],
  Shipment: SHIPPING_READ,
  ShipmentLine: SHIPPING_READ,
  Quotation: QUOTATIONS_READ,
  LetterOfCredit: CUSTOMS_READ,
  CustomsDeclaration: CUSTOMS_READ,
  Email: EMAIL_READ,
  EmailMessage: EMAIL_READ,
  ProductAsset: PRODUCTS_READ,
  DevelopmentCase: DEVELOPMENT_READ,
  ProductionStage: PRODUCTION_READ,
};

/**
 * 判定 actor 是否可读指定 targetType 的实体审计。
 * owner/admin 恒可（全局审计权与 /api/admin/audit-logs 一致）。
 */
export function canReadEntityAudit(actorRoles: string[], targetType: string): boolean {
  const roles = actorRoles as AgentRole[];
  if (roles.includes('owner') || roles.includes('admin')) return true;
  const allowed = AUDIT_ENTITY_READ_ROLES[targetType] ?? FALLBACK_READ;
  return roles.some(r => allowed.includes(r));
}

// ────────────────────────────────────────────────────────────────
// 薪酬类审计日志双层脱敏（防无 sensitive:salary 管理员经审计绕过门禁）
// ────────────────────────────────────────────────────────────────

const SAFE_AUDIT_FIELD_NAME_RE = /^[a-zA-Z_][a-zA-Z0-9_.-]{0,63}$/;
const SALARY_AUDIT_KEYWORD_RE = /salary|payroll|compensation|薪资|薪酬|工资/;

/** 大小写/分隔符不敏感识别薪酬、工资单类审计目标（含历史存量中英文命名变体）。 */
export function isSalaryAuditTargetType(targetType: unknown): boolean {
  if (typeof targetType !== 'string') return false;
  const normalized = targetType.trim().toLowerCase().replace(/[-_\s]/g, '');
  if (!normalized) return false;
  return SALARY_AUDIT_KEYWORD_RE.test(normalized);
}

/** 联合检查 targetType / action / detail 元字段，防历史非标准命名绕过脱敏。 */
export function isSalaryAuditLog(log: Record<string, any> | null | undefined): boolean {
  if (!log || typeof log !== 'object') return false;
  if (isSalaryAuditTargetType(log.targetType) || isSalaryAuditTargetType(log.action)) return true;
  if (log.detail && typeof log.detail === 'object' && !Array.isArray(log.detail)) {
    const d = log.detail as Record<string, unknown>;
    return isSalaryAuditTargetType(d.targetType)
      || isSalaryAuditTargetType(d.operation)
      || isSalaryAuditTargetType(d.source);
  }
  return false;
}

function collectSafeFieldNames(source: unknown, explicitFields?: string[]): string[] {
  const fields = new Set<string>();
  const add = (key: unknown) => {
    if (typeof key === 'string' && SAFE_AUDIT_FIELD_NAME_RE.test(key)) fields.add(key);
  };
  if (Array.isArray(explicitFields)) {
    for (const key of explicitFields) add(key);
  } else if (source && typeof source === 'object' && !Array.isArray(source)) {
    for (const [key, value] of Object.entries(source as Record<string, unknown>)) {
      if (value && typeof value === 'object' && !Array.isArray(value)) {
        for (const nestedKey of Object.keys(value as Record<string, unknown>)) add(nestedKey);
      } else {
        add(key);
      }
    }
  }
  return Array.from(fields).sort();
}

/** 写入层：薪酬相关审计仅保留动作、目标 ID、变更字段名与脱敏标记，不落盘原始金额/明细。 */
export function summarizeSalaryAuditAfter(
  ctx: { operation: string; targetType: string; targetId: string },
  source: Record<string, unknown> | undefined | null,
  changedFields?: string[],
): Record<string, unknown> {
  return {
    operation: ctx.operation,
    targetType: ctx.targetType,
    targetId: ctx.targetId,
    changedFields: collectSafeFieldNames(source, changedFields),
    redacted: true,
    redactionReason: 'SENSITIVE_SALARY',
  };
}

/** 读取/导出层：对无 sensitive:salary 的调用方剥离薪酬类审计中的敏感 detail 与字段前后值。 */
export function redactSalaryAuditLog<T extends Record<string, any>>(log: T): T {
  if (!isSalaryAuditLog(log)) return log;
  const redactedDetail: Record<string, unknown> = {
    redacted: true,
    redactionReason: 'SENSITIVE_SALARY',
  };
  if (log?.detail && typeof log.detail === 'object' && !Array.isArray(log.detail)) {
    const d = log.detail as Record<string, unknown>;
    if (typeof d.source === 'string') redactedDetail.source = d.source;
    if (typeof d.operation === 'string') redactedDetail.operation = d.operation;
    if (typeof d.targetType === 'string') redactedDetail.targetType = d.targetType;
    if (typeof d.targetId === 'string') redactedDetail.targetId = d.targetId;
    const rawFields = Array.isArray(d.changedFields)
      ? d.changedFields
      : d.after && typeof d.after === 'object' && !Array.isArray(d.after) && Array.isArray((d.after as Record<string, unknown>).changedFields)
        ? (d.after as Record<string, unknown>).changedFields as unknown[]
        : undefined;
    if (rawFields) {
      redactedDetail.changedFields = collectSafeFieldNames(null, rawFields.filter((f): f is string => typeof f === 'string'));
    }
  }
  const out: Record<string, unknown> = { ...log, detail: redactedDetail };
  if ('beforeValue' in log && log.beforeValue != null) out.beforeValue = '[REDACTED]';
  if ('afterValue' in log && log.afterValue != null) out.afterValue = '[REDACTED]';
  return out as T;
}

export function sanitizeAuditLogsForSalaryAccess<T extends Record<string, any>>(
  logs: T[],
  canReadSalary: boolean,
): T[] {
  return canReadSalary ? logs : logs.map(redactSalaryAuditLog);
}
