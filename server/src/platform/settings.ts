import { createAccountAccessService, invitationSummary, type AccountAccessOptions } from '../auth/accountAccess';
import { Router, type Request, type Response } from 'express';
import type { PrismaClient, Prisma } from '@prisma/client';
import { createAuthService, type TokenPayload } from '../auth/service';
import { randomBytes, randomUUID } from 'node:crypto';
import { invalidateAccountStatusCache } from '../auth/accountStatusGuard';
import { resolveAuditActorId } from '../audit/routeAudit';
import { isTokenRevoked, revokeAllSessions } from '../auth/sessionRevocation';
import { isCurrentSessionRevoked } from '../auth/currentSessionRevocation';
import { clearSessionCookie } from '../auth/sessionLifetime';
import { DEFAULT_LIST_TAKE, MAX_LIST_TAKE, parseListPagination, slicePaginatedRows } from '../shared/pagination';

const CONFIG_ID = 'platform::company-defaults';
export const MAX_SEAT_LIMIT = 2_147_483_647;
const MAX_AUDIT_PAGE = 1000;
export const COMPANY_DEFAULTS = { plan: 'standard', seatLimit: null as number | null };
export async function readCompanyDefaults(db: Pick<Prisma.TransactionClient, 'systemConfig'>) {
  const row = await db.systemConfig.findUnique({ where: { id: CONFIG_ID } });
  const value = row?.value as { plan?: string; seatLimit?: number | null } | null;
  return { plan: value?.plan || COMPANY_DEFAULTS.plan, seatLimit: value?.seatLimit ?? null, version: row?.version ?? 0 };
}
export type PlatformAdminActor = {
  userId: string;
  payload?: TokenPayload;
  rawToken?: string;
};
export type PlatformAdminTxStatus = 'ok' | 'forbidden' | 'revoked';

export async function verifyPlatformAdminInTx(
  tx: Prisma.TransactionClient,
  actor: string | PlatformAdminActor,
  rawToken?: string,
): Promise<PlatformAdminTxStatus> {
  const userId = typeof actor === 'string' ? actor : actor.userId;
  const payload = typeof actor === 'string' ? undefined : actor.payload;
  const token = rawToken ?? (typeof actor === 'string' ? undefined : actor.rawToken);
  if (typeof tx.userAccount?.findUnique !== 'function') {
    if (
      payload
      && (token || payload.sessionId)
      && typeof (tx as any).authSessionRevocation?.findUnique === 'function'
      && await isCurrentSessionRevoked(tx as any, payload, token)
    ) {
      return 'revoked';
    }
    return 'ok';
  }
  const row = await tx.userAccount.findUnique({
    where: { id: userId },
    select: {
      id: true,
      platformRole: true,
      status: true,
      deletedAt: true,
      metadata: true,
      companyMembers: { select: { id: true }, orderBy: { id: 'asc' }, take: 1 },
      roles: { select: { id: true }, orderBy: { id: 'asc' }, take: 1 },
    },
  });
  const activeAdmin = Boolean(
    row
    && row.platformRole === 'platform_admin'
    && row.status === 'active'
    && row.deletedAt === null
    && (!Array.isArray(row.companyMembers) || row.companyMembers.length === 0)
    && (!Array.isArray(row.roles) || row.roles.length === 0),
  );
  if (!activeAdmin) return 'forbidden';
  if (payload) {
    const issuedAt = typeof payload.credentialIssuedAt === 'number' && Number.isFinite(payload.credentialIssuedAt)
      ? payload.credentialIssuedAt
      : typeof (payload as any).iat === 'number' && Number.isFinite((payload as any).iat)
        ? (payload as any).iat
        : undefined;
    if (isTokenRevoked(row!.metadata, issuedAt, payload.credentialVersion)) {
      return 'revoked';
    }
    if (
      (token || payload.sessionId)
      && typeof (tx as any).authSessionRevocation?.findUnique === 'function'
      && await isCurrentSessionRevoked(tx as any, payload, token)
    ) {
      return 'revoked';
    }
  }
  return 'ok';
}

export async function isActivePlatformAdminInTx(
  tx: Prisma.TransactionClient,
  actor: string | PlatformAdminActor,
  rawToken?: string,
): Promise<boolean> {
  return (await verifyPlatformAdminInTx(tx, actor, rawToken)) === 'ok';
}
/** All routes share the same live platform-identity guard as company provisioning. */
export function platformSettingsRouter(db: PrismaClient, authorize: (req: Request, res: Response) => Promise<PlatformAdminActor | null>, options:AccountAccessOptions={}) {
  const router = Router();
  const access=createAccountAccessService(db,options);
  router.get('/settings', async (req, res, next) => {
    try { if (!await authorize(req, res)) return; res.json({ ok: true, defaults: await readCompanyDefaults(db) }); } catch (e) { next(e); }
  });
  router.patch('/settings', async (req, res, next) => {
    try {
      const actor = await authorize(req, res); if (!actor) return;
      const { plan, seatLimit, version } = req.body ?? {};
      if (typeof plan !== 'string' || !plan.trim() || plan.trim().length > 80 || !(seatLimit === null || (Number.isSafeInteger(seatLimit) && seatLimit > 0 && seatLimit <= MAX_SEAT_LIMIT)) || !Number.isSafeInteger(version) || version < 0) {
        res.status(400).json({ ok: false, message: '请填写服务方案、有效席位上限和配置版本。' }); return;
      }
      const result = await db.$transaction(async tx => {
        if (typeof (tx as any).$executeRaw === 'function') {
          await tx.$executeRaw`SELECT pg_advisory_xact_lock(190019, 2)`;
          await tx.$executeRaw`SELECT pg_advisory_xact_lock(190019, 1)`;
        }
        const adminStatus = await verifyPlatformAdminInTx(tx, actor, actor.rawToken);
        if (adminStatus !== 'ok') return adminStatus;
        const before = await readCompanyDefaults(tx);
        if (before.version !== version) return null;
        const value = { plan: plan.trim(), seatLimit };
        const row = await tx.systemConfig.upsert({ where: { id: CONFIG_ID }, create: { id: CONFIG_ID, scope: 'platform', key: 'company-defaults', group: 'provisioning', label: '公司开户默认设置', valueType: 'json', value, updatedAt: BigInt(Date.now()), updatedBy: actor.userId }, update: { value, version: { increment: 1 }, updatedAt: BigInt(Date.now()), updatedBy: actor.userId } });
        const { actorId: auditActorId, unknownClaim } = await resolveAuditActorId(tx, actor.userId);
        await tx.auditLog.create({ data: { id: randomUUID(), actorId: auditActorId, action: 'platform.settings.update', targetType: 'SystemConfig', targetId: CONFIG_ID, detail: { before, after: value, ...(unknownClaim ? { unknownActorClaim: unknownClaim } : {}) } } });
        return { ...value, version: row.version };
      });
      if (result === 'revoked') { clearSessionCookie(res); res.status(401).json({ ok: false, error: 'SESSION_REVOKED', message: '登录已失效，请重新登录。' }); return; }
      if (result === 'forbidden') { res.status(403).json({ ok: false, message: '当前平台账号已停用或失效，请重新登录。' }); return; }
      if (!result) { res.status(409).json({ ok: false, message: '设置已被其他管理员修改，请重新读取后再保存。' }); return; }
      res.json({ ok: true, defaults: result });
    } catch (e) { next(e); }
  });
  router.get('/staff', async (req, res, next) => {
    try {
      if (!await authorize(req, res)) return;
      const pagination = parseListPagination(req.query as Record<string, unknown>, DEFAULT_LIST_TAKE, MAX_LIST_TAKE);
      if (!pagination.ok) { const { message } = pagination; res.status(400).json({ ok: false, error: 'INVALID_PAGINATION', message }); return; }
      const rows = await db.userAccount.findMany({
        where: { platformRole: 'platform_admin', deletedAt: null, companyMembers: { none: {} }, roles: { none: {} } },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        take: pagination.take + 1,
        ...(pagination.skip !== undefined ? { skip: pagination.skip } : {}),
        select: { id: true, displayName: true, email: true, status: true, lastLoginAt: true, metadata: true },
      });
      const paged = slicePaginatedRows(rows, pagination.take, pagination.skip);
      res.json({
        ok: true,
        hasMore: paged.hasMore,
        pagination: paged.pagination,
        staff: paged.items.map(({ metadata, ...row }) => ({ ...row, invitation: invitationSummary(metadata) })),
      });
    } catch (e) { next(e); }
  });
  router.post('/staff', async (req, res, next) => {
    try {
      const actor = await authorize(req, res); if (!actor) return;
      const email = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';
      const displayName = typeof req.body?.displayName === 'string' ? req.body.displayName.trim() : '';
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254 || !displayName || displayName.length > 120) { res.status(400).json({ ok: false, message: '请填写姓名和有效的工作邮箱。' }); return; }
      const initialPassword = randomBytes(24).toString('base64url');
      const passwordHash = await createAuthService().hashPassword(initialPassword);
      const staff = await db.$transaction(async tx => {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(190019, 2)`;
        const adminStatus = await verifyPlatformAdminInTx(tx, actor, actor.rawToken);
        if (adminStatus !== 'ok') return adminStatus;
        if (typeof (tx as any).$queryRaw === 'function') {
          await (tx as any).$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${email}, 91))`;
        }
        if (await tx.userAccount.findFirst({ where: { email: { equals: email, mode: 'insensitive' } } })) return null;
        const row = await tx.userAccount.create({ data: { id: 'platform_' + randomUUID(), displayName, email, passwordHash, platformRole: 'platform_admin', status: 'active', metadata: { forceChangePassword: true } }, select: { id: true, displayName: true, email: true, status: true, lastLoginAt: true } });
        const { actorId: auditActorId, unknownClaim } = await resolveAuditActorId(tx, actor.userId);
        await tx.auditLog.create({ data: { id: randomUUID(), actorId: auditActorId, action: 'platform.staff.create', targetType: 'UserAccount', targetId: row.id, detail: { displayName, email, ...(unknownClaim ? { unknownActorClaim: unknownClaim } : {}) } } });
        return row;
      });
      if (staff === 'revoked') { clearSessionCookie(res); res.status(401).json({ ok: false, error: 'SESSION_REVOKED', message: '登录已失效，请重新登录。' }); return; }
      if (staff === 'forbidden') { res.status(403).json({ ok: false, message: '当前平台账号已停用或失效，请重新登录。' }); return; }
      if (!staff) { res.status(409).json({ ok: false, message: '该邮箱已有账号。请使用独立的平台工作邮箱，不能将公司账号转换为平台人员。' }); return; }
      const invitation=await access.deliver(staff.id,'invite',actor.userId);
      res.status(201).json({ ok: true, staff, invitation });
    } catch (e) { if ((e as { code?: string }).code === 'P2002') { res.status(409).json({ ok: false, message: '该邮箱已有账号。' }); return; } next(e); }
  });
  router.post('/staff/:id/invitation', async(req,res,next)=>{
    try{const actor=await authorize(req,res);if(!actor)return;
      const check = await db.$transaction(async tx => {
        if (typeof tx.$executeRaw === 'function') {
          await tx.$executeRaw`SELECT pg_advisory_xact_lock(190019, 2)`;
        }
        const adminStatus = await verifyPlatformAdminInTx(tx, actor, actor.rawToken);
        if (adminStatus === 'revoked') return { status: 'revoked' as const };
        if (adminStatus === 'forbidden') return { status: 'forbidden' as const };
        const target = await tx.userAccount.findFirst({
          where: { id: req.params.id, platformRole: 'platform_admin', deletedAt: null, companyMembers: { none: {} }, roles: { none: {} } },
          select: { id: true, status: true },
        });
        if (!target) return { status: 'missing' as const };
        if (target.status !== 'active') return { status: 'inactive' as const };
        return { status: 'ok' as const, id: target.id };
      });
      if (check.status === 'revoked') { clearSessionCookie(res); return res.status(401).json({ ok: false, error: 'SESSION_REVOKED', message: '登录已失效，请重新登录。' }); }
      if (check.status === 'forbidden') return res.status(403).json({ ok: false, message: '当前平台账号已停用或失效，请重新登录。' });
      if (check.status === 'missing') return res.status(404).json({ ok: false, message: '平台人员不存在。' });
      if (check.status === 'inactive') return res.status(409).json({ ok: false, message: '该平台账号已停用，无法补发邀请。' });
      return res.json({ok:true,invitation:await access.deliver(check.id,'invite',actor.userId)});
    }catch(e){next(e);}
  });
  router.patch('/staff/:id', async (req, res, next) => {
    try {
      const actor = await authorize(req, res); if (!actor) return;
      const status = req.body?.status;
      if (!['active', 'disabled'].includes(status)) { res.status(400).json({ ok: false, message: '账号状态无效。' }); return; }
      if (req.params.id === actor.userId && status !== 'active') { res.status(409).json({ ok: false, message: '不能停用当前登录的平台账号。' }); return; }
      const result = await db.$transaction(async tx => {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(190019, 2)`;
        const adminStatus = await verifyPlatformAdminInTx(tx, actor, actor.rawToken);
        if (adminStatus !== 'ok') return adminStatus;
        if (typeof tx.$queryRaw === 'function') {
          await tx.$queryRaw`SELECT "id" FROM "UserAccount" WHERE "id" = ${req.params.id} AND "platformRole" = 'platform_admin' FOR NO KEY UPDATE`;
        }
        const where = { platformRole: 'platform_admin', deletedAt: null, companyMembers: { none: {} }, roles: { none: {} } };
        const account = await tx.userAccount.findFirst({ where: { ...where, id: req.params.id } });
        if (!account) return 'missing';
        if (status !== 'active' && await tx.userAccount.count({ where: { ...where, status: 'active' } }) <= 1) return 'last';
        await tx.userAccount.update({ where: { id: account.id }, data: account.status === status ? { status } : { status, metadata: revokeAllSessions(account.metadata) as any } });
        const { actorId: auditActorId, unknownClaim } = await resolveAuditActorId(tx, actor.userId);
        await tx.auditLog.create({ data: { id: randomUUID(), actorId: auditActorId, action: 'platform.staff.update', targetType: 'UserAccount', targetId: account.id, detail: { before: account.status, after: status, ...(unknownClaim ? { unknownActorClaim: unknownClaim } : {}) } } });
        return 'ok';
      });
      if (result === 'revoked') { clearSessionCookie(res); res.status(401).json({ ok: false, error: 'SESSION_REVOKED', message: '登录已失效，请重新登录。' }); return; }
      if (result === 'forbidden') { res.status(403).json({ ok: false, message: '当前平台账号已停用或失效，请重新登录。' }); return; }
      if (result === 'missing') { res.status(404).json({ ok: false, message: '平台人员不存在。' }); return; }
      if (result === 'last') { res.status(409).json({ ok: false, message: '至少保留一位启用的平台管理员。' }); return; }
      invalidateAccountStatusCache(req.params.id); res.json({ ok: true });
    } catch (e) { next(e); }
  });
  router.get('/audit', async (req, res, next) => {
    try {
      if (!await authorize(req, res)) return;
      const page = Number(req.query.page ?? 1);
      if (!Number.isSafeInteger(page) || page < 1 || page > MAX_AUDIT_PAGE) { res.status(400).json({ ok: false, message: '页码无效。' }); return; }
      const where = {
        OR: [
          { action: { startsWith: 'platform.' } },
          { action: { in: ['platform_company_enter', 'platform_company_exit', 'platform_company_settings_update'] } },
        ],
      };
      const [total, logs] = await db.$transaction([db.auditLog.count({ where }), db.auditLog.findMany({ where, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], skip: (page - 1) * 30, take: 30, select: { id: true, action: true, targetId: true, createdAt: true, actor: { select: { displayName: true, email: true } } } })]);
      res.json({ ok: true, total, page, logs });
    } catch (e) { next(e); }
  });
  return router;
}
