import { PrismaClient } from '@prisma/client';
import { resolveRelationCoordinates } from './geoResolve';
import { syncRelationEntityReferences, deactivateEntityLinks } from '../entities/sync';
import { SYSTEM_AUDIT_ACTOR, writeRouteAuditLog } from '../audit/routeAudit';

export const VALID_RELATION_CATEGORIES = new Set(['Customer', 'Supplier', 'Agent', 'Partner', 'Government', 'Internal', 'Other']);
export const RELATION_UPDATE_FIELDS = ['name', 'category', 'type', 'isOrganization', 'parentId', 'reportsToId', 'role', 'department', 'tags', 'contactInfo', 'rating', 'lastInteraction', 'preferences', 'website', 'chineseName', 'englishName', 'creditLevel', 'summary', 'primaryContactName', 'primaryContactEmail', 'primaryContactPhone', 'backupContacts', 'shipToAddresses', 'financialNotes', 'paymentTerms', 'paymentPreference', 'currency', 'taxId', 'creditLimit', 'officialAddress', 'factoryAddresses', 'warehouseAddress', 'billingAddress', 'shippingAddress', 'coordinates', 'phone', 'mobile', 'wechat', 'whatsapp', 'email', 'otherContacts', 'birthday', 'language', 'timezone', 'personalNote'] as const;

export type RelationMutationErrorCode =
  | 'INVALID_CATEGORY'
  | 'VALIDATION_FAILED'
  | 'NOT_FOUND'
  | 'CONFLICT'
  | 'CREDIT_FROZEN_OR_REVOKED'
  | 'CREATE_FAILED'
  | 'UPDATE_FAILED'
  | 'DELETE_FAILED';

export interface RelationMutationError {
  code: RelationMutationErrorCode;
  message: string;
}

export interface RelationMutationResult {
  ok: boolean;
  data?: { relation: any; auditId: string };
  error?: RelationMutationError;
}

export function isValidRelationCategory(category: string): boolean {
  return VALID_RELATION_CATEGORIES.has(category);
}

export function validateRelationCategory(input: any): RelationMutationError | null {
  const rawCategory = String((input || {}).category || '').trim();
  if (rawCategory && !isValidRelationCategory(rawCategory)) {
    return { code: 'INVALID_CATEGORY', message: `category must be one of: ${[...VALID_RELATION_CATEGORIES].join(', ')}` };
  }
  return null;
}

function parseOptionalNonNegativeNumber(raw: unknown): { ok: true; value: number | null } | { ok: false } {
  if (raw === undefined || raw === null || raw === '') return { ok: true, value: null };
  if (typeof raw === 'boolean' || typeof raw === 'object') return { ok: false };
  const n = typeof raw === 'string' ? Number(raw.trim()) : Number(raw);
  if (!Number.isFinite(n) || n < 0) return { ok: false };
  return { ok: true, value: n };
}

export function validateRelationCreditLimit(input: any): RelationMutationError | null {
  if (!input || typeof input !== 'object' || !Object.prototype.hasOwnProperty.call(input, 'creditLimit')) return null;
  const parsed = parseOptionalNonNegativeNumber(input.creditLimit);
  if (!parsed.ok) {
    return { code: 'VALIDATION_FAILED', message: 'creditLimit must be a non-negative finite number' };
  }
  return null;
}

export function normalizeJsonArray(value: unknown): unknown[] {
  if (Array.isArray(value)) return value;
  if (typeof value !== 'string') return [];
  const trimmed = value.trim();
  if (!trimmed) return [];
  try {
    const parsed = JSON.parse(trimmed);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return trimmed
      .split('\n')
      .map((line) => line.trim())
      .filter(Boolean)
      .map((line) => ({ text: line }));
  }
}

export function toRelationDbPayload(input: any): Record<string, unknown> {
  const coordinates = input.coordinates || {};
  let lat: number | null = coordinates.lat ?? null;
  let lng: number | null = coordinates.lng ?? null;

  if (lat == null || lng == null) {
    const resolved = resolveRelationCoordinates({
      officialAddress: input.officialAddress,
      factoryAddresses: Array.isArray(input.factoryAddresses) ? input.factoryAddresses.map(String) : [],
      shipToAddresses: normalizeJsonArray(input.shipToAddresses) as Array<{ city?: string; address?: string }>,
      shippingAddress: input.shippingAddress,
      country: input.country,
    });
    if (resolved) {
      if (lat == null) lat = resolved.lat;
      if (lng == null) lng = resolved.lng;
    }
  }

  return {
    id: String(input.id || `REL-${Date.now()}`),
    name: String(input.name || ''),
    category: String(input.category || 'Other'),
    type: String(input.type || input.category || 'Other'),
    isOrganization: Boolean(input.isOrganization),
    parentId: input.parentId || null,
    reportsToId: input.reportsToId || null,
    role: input.role || null,
    department: input.department || null,
    // 归属三键（v2.1 组为主视野的行级权限锚点）：
    // ownerId=归属人（本人维可见/可写的判定核心）、departmentId=目录归属、
    // stage=销售阶段、code=档案编号。V2 createRelation 传入却被旧白名单丢弃，
    // 导致建档后 ownerId 落空——创建者对自己的客户失去写权限（DR-042 §6.1 判定）。
    ownerId: input.ownerId || null,
    departmentId: input.departmentId || null,
    stage: input.stage || null,
    code: input.code || null,
    // v2.2（DR-042 §4.4）：L1 档案层敏感标记（normal=图书馆全公司可查 / confidential=本人维+管理角色）
    sensitivity: input.sensitivity === 'confidential' ? 'confidential' : 'normal',
    tags: Array.isArray(input.tags) ? input.tags.map(String) : [],
    contactInfo: String(input.contactInfo || ''),
    rating: Number(input.rating || 3),
    lastInteraction: BigInt(Number(input.lastInteraction || Date.now())),
    preferences: input.preferences || '',
    deletedAt: input.deletedAt ? BigInt(Number(input.deletedAt)) : null,
    website: input.website || null,
    chineseName: input.chineseName || null,
    englishName: input.englishName || null,
    creditLevel: input.creditLevel || null,
    summary: input.summary || null,
    primaryContactName: input.primaryContactName || null,
    primaryContactEmail: input.primaryContactEmail || null,
    primaryContactPhone: input.primaryContactPhone || null,
    backupContacts: normalizeJsonArray(input.backupContacts),
    shipToAddresses: normalizeJsonArray(input.shipToAddresses),
    financialNotes: input.financialNotes || null,
    paymentTerms: input.paymentTerms || null,
    paymentPreference: input.paymentPreference || null,
    currency: input.currency || null,
    taxId: input.taxId || null,
    creditLimit: (() => { const p = parseOptionalNonNegativeNumber(input.creditLimit); return p.ok ? p.value : null; })(),
    officialAddress: input.officialAddress || null,
    factoryAddresses: Array.isArray(input.factoryAddresses) ? input.factoryAddresses.map(String) : [],
    warehouseAddress: input.warehouseAddress || null,
    billingAddress: input.billingAddress || null,
    shippingAddress: input.shippingAddress || null,
    coordinatesLat: lat,
    coordinatesLng: lng,
    phone: input.phone || null,
    mobile: input.mobile || null,
    wechat: input.wechat || null,
    whatsapp: input.whatsapp || null,
    email: input.email || null,
    otherContacts: normalizeJsonArray(input.otherContacts),
    birthday: input.birthday || null,
    language: input.language || null,
    timezone: input.timezone || null,
    personalNote: input.personalNote || null,
    // 联系人统一（自 Contact 实体并入）：仅 isOrganization=false 的人物记录消费
    isPrimary: Boolean(input.isPrimary),
    isDecisionMaker: Boolean(input.isDecisionMaker),
    contactStatus: input.contactStatus || null,
  };
}

function hasOwn(input: any, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(input || {}, key);
}

export function toRelationUpdatePayload(input: any): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if (hasOwn(input, 'name')) out.name = String(input.name || '');
  if (hasOwn(input, 'category')) out.category = String(input.category || 'Other');
  if (hasOwn(input, 'type')) out.type = String(input.type || input.category || 'Other');
  if (hasOwn(input, 'isOrganization')) out.isOrganization = Boolean(input.isOrganization);
  if (hasOwn(input, 'parentId')) out.parentId = input.parentId || null;
  if (hasOwn(input, 'reportsToId')) out.reportsToId = input.reportsToId || null;
  if (hasOwn(input, 'role')) out.role = input.role || null;
  if (hasOwn(input, 'department')) out.department = input.department || null;
  // 归属键（与 toRelationDbPayload 对齐）：转归属/调部门/改阶段/改编号走更新链路
  if (hasOwn(input, 'ownerId')) out.ownerId = input.ownerId || null;
  if (hasOwn(input, 'departmentId')) out.departmentId = input.departmentId || null;
  if (hasOwn(input, 'stage')) out.stage = input.stage || null;
  if (hasOwn(input, 'code')) out.code = input.code || null;
  // v2.2（DR-042 §4.4）：敏感标记更新（仅 normal/confidential 合法值落库）
  if (hasOwn(input, 'sensitivity')) {
    out.sensitivity = input.sensitivity === 'confidential' ? 'confidential' : 'normal';
  }
  if (hasOwn(input, 'tags')) out.tags = Array.isArray(input.tags) ? input.tags.map(String) : [];
  if (hasOwn(input, 'contactInfo')) out.contactInfo = String(input.contactInfo || '');
  if (hasOwn(input, 'rating')) out.rating = Number(input.rating || 3);
  if (hasOwn(input, 'lastInteraction')) out.lastInteraction = BigInt(Number(input.lastInteraction || Date.now()));
  if (hasOwn(input, 'preferences')) out.preferences = input.preferences || '';
  if (hasOwn(input, 'website')) out.website = input.website || null;
  if (hasOwn(input, 'chineseName')) out.chineseName = input.chineseName || null;
  if (hasOwn(input, 'englishName')) out.englishName = input.englishName || null;
  if (hasOwn(input, 'creditLevel')) out.creditLevel = input.creditLevel || null;
  if (hasOwn(input, 'summary')) out.summary = input.summary || null;
  if (hasOwn(input, 'primaryContactName')) out.primaryContactName = input.primaryContactName || null;
  if (hasOwn(input, 'primaryContactEmail')) out.primaryContactEmail = input.primaryContactEmail || null;
  if (hasOwn(input, 'primaryContactPhone')) out.primaryContactPhone = input.primaryContactPhone || null;
  if (hasOwn(input, 'backupContacts')) out.backupContacts = normalizeJsonArray(input.backupContacts);
  if (hasOwn(input, 'shipToAddresses')) out.shipToAddresses = normalizeJsonArray(input.shipToAddresses);
  if (hasOwn(input, 'financialNotes')) out.financialNotes = input.financialNotes || null;
  if (hasOwn(input, 'paymentTerms')) out.paymentTerms = input.paymentTerms || null;
  if (hasOwn(input, 'paymentPreference')) out.paymentPreference = input.paymentPreference || null;
  if (hasOwn(input, 'currency')) out.currency = input.currency || null;
  if (hasOwn(input, 'taxId')) out.taxId = input.taxId || null;
  if (hasOwn(input, 'creditLimit')) {
    const p = parseOptionalNonNegativeNumber(input.creditLimit);
    out.creditLimit = p.ok ? p.value : null;
  }
  if (hasOwn(input, 'officialAddress')) out.officialAddress = input.officialAddress || null;
  if (hasOwn(input, 'factoryAddresses')) out.factoryAddresses = Array.isArray(input.factoryAddresses) ? input.factoryAddresses.map(String) : [];
  if (hasOwn(input, 'warehouseAddress')) out.warehouseAddress = input.warehouseAddress || null;
  if (hasOwn(input, 'billingAddress')) out.billingAddress = input.billingAddress || null;
  if (hasOwn(input, 'shippingAddress')) out.shippingAddress = input.shippingAddress || null;
  if (hasOwn(input, 'coordinates')) {
    const coordinates = input.coordinates || {};
    out.coordinatesLat = coordinates.lat ?? null;
    out.coordinatesLng = coordinates.lng ?? null;
  }
  if (hasOwn(input, 'phone')) out.phone = input.phone || null;
  if (hasOwn(input, 'mobile')) out.mobile = input.mobile || null;
  if (hasOwn(input, 'wechat')) out.wechat = input.wechat || null;
  if (hasOwn(input, 'whatsapp')) out.whatsapp = input.whatsapp || null;
  if (hasOwn(input, 'email')) out.email = input.email || null;
  if (hasOwn(input, 'otherContacts')) out.otherContacts = normalizeJsonArray(input.otherContacts);
  if (hasOwn(input, 'birthday')) out.birthday = input.birthday || null;
  if (hasOwn(input, 'language')) out.language = input.language || null;
  if (hasOwn(input, 'timezone')) out.timezone = input.timezone || null;
  if (hasOwn(input, 'personalNote')) out.personalNote = input.personalNote || null;
  // 联系人统一（自 Contact 实体并入）：仅 isOrganization=false 的人物记录消费
  if (hasOwn(input, 'isPrimary')) out.isPrimary = Boolean(input.isPrimary);
  if (hasOwn(input, 'isDecisionMaker')) out.isDecisionMaker = Boolean(input.isDecisionMaker);
  if (hasOwn(input, 'contactStatus')) out.contactStatus = input.contactStatus || null;
  return out;
}

export function serializeRelation(row: any) {
  const out: any = { ...row };
  if (typeof out.lastInteraction === 'bigint') out.lastInteraction = Number(out.lastInteraction);
  if (typeof out.deletedAt === 'bigint') out.deletedAt = Number(out.deletedAt);
  if (out.coordinatesLat !== null && out.coordinatesLat !== undefined && out.coordinatesLng !== null && out.coordinatesLng !== undefined) {
    out.coordinates = { lat: out.coordinatesLat, lng: out.coordinatesLng };
  }
  delete out.coordinatesLat;
  delete out.coordinatesLng;
  return out;
}

function toRelationError(e: any, fallback: RelationMutationErrorCode): RelationMutationError {
  if (e?.code === 'INVALID_CATEGORY' || e?.code === 'VALIDATION_FAILED' || e?.code === 'NOT_FOUND' || e?.code === 'CONFLICT' || e?.code === 'CREDIT_FROZEN_OR_REVOKED') {
    return { code: e.code, message: String(e.message ?? e) };
  }
  if (e?.code === 'P2002') {
    return { code: 'CONFLICT', message: 'relation already exists' };
  }
  const safeMessage = fallback === 'CREATE_FAILED'
    ? 'failed to create relation'
    : fallback === 'UPDATE_FAILED'
      ? 'failed to update relation'
      : 'failed to delete relation';
  return { code: fallback, message: safeMessage };
}

function throwCoded(code: RelationMutationErrorCode, message: string, statusCode: number): never {
  throw Object.assign(new Error(message), { code, statusCode });
}

export async function createRelation(params: {
  prisma: PrismaClient;
  input: any;
  actorId?: string;
  ip?: string | null;
}): Promise<RelationMutationResult> {
  const { prisma, input, actorId, ip } = params;
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    return { ok: false, error: { code: 'VALIDATION_FAILED', message: 'input must be a plain object' } };
  }
  const categoryError = validateRelationCategory(input);
  if (categoryError) return { ok: false, error: categoryError };
  const creditError = validateRelationCreditLimit(input);
  if (creditError) return { ok: false, error: creditError };
  const payload = toRelationDbPayload(input || {});
  if (!payload.id || !payload.name) return { ok: false, error: { code: 'VALIDATION_FAILED', message: 'id and name are required' } };
  try {
    const result = await (prisma as any).$transaction(async (tx: any) => {
      if (typeof tx.relation?.findUnique === 'function') {
        const existing = await tx.relation.findUnique({ where: { id: payload.id }, select: { id: true } });
        if (existing) throwCoded('CONFLICT', 'relation already exists', 409);
      }
      const rel = typeof tx.relation?.create === 'function'
        ? await tx.relation.create({ data: payload })
        : await tx.relation.upsert({ where: { id: payload.id }, update: payload, create: payload });
      await syncRelationEntityReferences(prisma, rel as any, { source: 'relations.create' }, tx);
      const auditId = await writeRouteAuditLog({
        prisma: tx, actorId: actorId || SYSTEM_AUDIT_ACTOR, source: 'route:relation:create',
        operation: 'create_relation', targetType: 'Relation', targetId: rel.id,
        after: { id: rel.id, name: rel.name, category: rel.category, type: rel.type },
        ip: ip || null,
      });
      return { relation: rel, auditId };
    });
    return { ok: true, data: result };
  } catch (e: any) {
    return { ok: false, error: toRelationError(e, 'CREATE_FAILED') };
  }
}

export async function updateRelation(params: {
  prisma: PrismaClient;
  relationId: string;
  input: any;
  actorId?: string;
  ip?: string | null;
}): Promise<RelationMutationResult> {
  const { prisma, relationId, input, actorId, ip } = params;
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    return { ok: false, error: { code: 'VALIDATION_FAILED', message: 'input must be a plain object' } };
  }
  const categoryError = validateRelationCategory(input);
  if (categoryError) return { ok: false, error: categoryError };
  const creditError = validateRelationCreditLimit(input);
  if (creditError) return { ok: false, error: creditError };
  try {
    const result = await (prisma as any).$transaction(async (tx: any) => {
      const existing = await tx.relation.findUnique({ where: { id: relationId } });
      if (!existing || existing.deletedAt) throwCoded('NOT_FOUND', 'relation not found', 404);
      const payload = toRelationUpdatePayload(input || {});
      if (Object.prototype.hasOwnProperty.call(payload, 'creditLimit')) {
        const oldLim = existing.creditLimit === null || existing.creditLimit === undefined ? null : Number(existing.creditLimit);
        const newLim = payload.creditLimit === null || payload.creditLimit === undefined ? null : Number(payload.creditLimit);
        if (oldLim !== newLim) {
          if (typeof tx.$executeRaw === 'function') {
            await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${relationId}, 73))`;
          }
          let frozenOrRevoked = false;
          if (typeof tx.creditLimit?.findFirst === 'function') {
            const b = await tx.creditLimit.findFirst({ where: { relationId, deletedAt: null, status: { in: ['Frozen', 'Revoked'] } }, orderBy: { id: 'asc' }, select: { id: true, status: true } });
            frozenOrRevoked = Boolean(b && (!b.status || b.status === 'Frozen' || b.status === 'Revoked'));
          } else if (typeof tx.creditLimit?.findMany === 'function') {
            const rows = await tx.creditLimit.findMany({ where: { relationId, deletedAt: null, status: { in: ['Frozen', 'Revoked'] } }, orderBy: { id: 'asc' }, take: 1 });
            frozenOrRevoked = Array.isArray(rows) && rows.some((r: any) => !r?.status || r.status === 'Frozen' || r.status === 'Revoked');
          }
          if (frozenOrRevoked) throwCoded('CREDIT_FROZEN_OR_REVOKED', 'customer credit limit is frozen or revoked', 409);
        }
      }
      let upd: any;
      if (typeof tx.relation?.updateMany === 'function') {
        const cas = await tx.relation.updateMany({ where: { id: relationId, deletedAt: null }, data: payload });
        if (cas.count !== 1) throwCoded('NOT_FOUND', 'relation not found', 404);
        upd = (typeof tx.relation?.findUnique === 'function' ? await tx.relation.findUnique({ where: { id: relationId } }) : null) ?? { ...existing, ...payload };
      } else {
        upd = await tx.relation.update({ where: { id: relationId }, data: payload });
      }
      await syncRelationEntityReferences(prisma, upd as any, { source: 'relations.update' }, tx);
      const auditId = await writeRouteAuditLog({
        prisma: tx, actorId: actorId || SYSTEM_AUDIT_ACTOR, source: 'route:relation:update',
        operation: 'update_relation', targetType: 'Relation', targetId: upd.id,
        before: { name: existing.name, category: existing.category, type: existing.type },
        after: { name: upd.name, category: upd.category, type: upd.type },
        ip: ip || null,
      });
      return { relation: upd, auditId };
    });
    return { ok: true, data: result };
  } catch (e: any) {
    return { ok: false, error: toRelationError(e, 'UPDATE_FAILED') };
  }
}

export async function deleteRelation(params: {
  prisma: PrismaClient;
  relationId: string;
  actorId?: string;
  ip?: string | null;
}): Promise<RelationMutationResult> {
  const { prisma, relationId, actorId, ip } = params;
  try {
    const result = await (prisma as any).$transaction(async (tx: any) => {
      const existing = await tx.relation.findUnique({ where: { id: relationId }, select: { id: true, name: true, category: true, type: true, isOrganization: true, deletedAt: true } });
      if (!existing || existing.deletedAt) throwCoded('NOT_FOUND', 'relation not found', 404);
      const now = BigInt(Date.now());
      let del: any;
      if (typeof tx.relation?.updateMany === 'function') {
        const cas = await tx.relation.updateMany({ where: { id: relationId, deletedAt: null }, data: { deletedAt: now } });
        if (cas.count !== 1) throwCoded('NOT_FOUND', 'relation not found', 404);
        del = { ...existing, deletedAt: now };
      } else {
        del = await tx.relation.update({ where: { id: relationId }, data: { deletedAt: now } });
      }
      await deactivateEntityLinks(tx, 'relation', relationId, now);
      await deactivateEntityLinks(tx, existing.isOrganization ? 'relation.organization' : 'relation.contact', relationId, now);
      const auditId = await writeRouteAuditLog({
        prisma: tx, actorId: actorId || SYSTEM_AUDIT_ACTOR, source: 'route:relation:delete',
        operation: 'delete_relation', targetType: 'Relation', targetId: del.id,
        before: { id: del.id, name: existing.name, category: existing.category, type: existing.type },
        ip: ip || null,
      });
      return { relation: del, auditId };
    });
    return { ok: true, data: result };
  } catch (e: any) {
    return { ok: false, error: toRelationError(e, 'DELETE_FAILED') };
  }
}
