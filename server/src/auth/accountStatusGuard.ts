/**
 * accountStatusGuard.ts — REQ2-13 停用即时失效守卫（DR-056-③）
 *
 * 设计真源：docs/design/04-模块设计/02-客户与开拓/业务员离职一键交接.md §2 DR-056-③
 *
 * 既有缺口（根因）：extractActorFromRequest 仅 jwt.verify 验签，不查 UserAccount.status；
 * token TTL 7 天——账号停用后旧 token 在过期前仍持有全部 API 权限，违反 X-07「离职者立即失去访问」。
 *
 * 修复策略（组合根拦截）：
 *   - 挂载于 index.ts（cookieParser 之后、全部业务路由之前）
 *   - 凡携带可验签 JWT 的请求 → 查账号状态（30s TTL 内存缓存，防每请求打库）
 *   - 非 active 状态（disabled / suspended / pending / inactive 等）/ 软删 / 不存在 → 401 ACCOUNT_DISABLED + 清 cookie
 *   - 缓存即时失效：invalidateAccountStatusCache(userId)（停用/交接路径同进程调用——单节点部署成立）
 *   - 缓存淘汰：超过容量上限时按 LRU 淘汰最老键（避免整表清空引起瞬时击穿）
 *   - fail-closed：DB 查询异常 / 守卫自身异常 → 503 AUTHORIZATION_UNAVAILABLE（不缓存异常结果或不存在账号）
 */
import { Request, Response, NextFunction } from 'express';
import { PrismaClient } from '@prisma/client';
import jwt from 'jsonwebtoken';
import { extractActorFromRequest, pickRequestToken } from './middleware';
import { sessionRevokedBeforeSec } from './sessionRevocation';
import { clearSessionCookie } from './sessionLifetime';
import { logger } from '../lib/logger';
import {isPublicSessionPath} from './publicSessionPaths';

const CACHE_TTL_MS = 30_000;
const CACHE_MAX_ENTRIES = 5_000;

type CacheEntry = { credentialVersion?:string; blocked: boolean; revokedBeforeSec: number; mustChangePassword: boolean; passwordChangeReason?: string; checkedAt: number };
type AccountGate = Omit<CacheEntry, 'checkedAt'>;
const MISSING_ACCOUNT: AccountGate = { blocked: true, revokedBeforeSec: 0, mustChangePassword: false };

/** 待强制改密（首次登录 / 管理员重置）的账号只能使用 /auth/*（读取本人、改密、退出），业务接口的读写都须先改密。 */
/** Express 路由与 app.use('/api') 默认大小写不敏感、容忍重复斜杠，守卫须按同一口径归一化后再判定，否则 /API/orders 可越过拦截。 */
function normalizedPath(url: string): string {
  return (url.split('?')[0] || '/').toLowerCase().replace(/\/{2,}/g, '/').replace(/^\/bambook(?=\/api(?:\/|$))/, '');
}
const API_PATH = /^\/api(?:\/|$)/;
/** 待改密时 /api 下默认拒绝，仅放行登录/本人态/改密/登出/健康检查（严禁放行改邮箱等敏感修改接口）；/api 以外只有静态资源与 SPA。 */
const PASSWORD_CHANGE_ALLOWED = /^\/api\/(?:auth\/(?:change-password|logout|logout-all|login|refresh|csrf-token)\/?$|health\/?$)/;
const PASSWORD_CHANGE_ALLOWED_GET = /^\/api\/auth\/me\/?$/;
export function passwordChangeRequiredMessage(reason: unknown): string {
  return reason === 'initial' || reason === 'invite' ? '首次登录请先修改初始密码。' : '管理员已重置你的密码，请先修改登录密码。';
}
const statusCache = new Map<string, CacheEntry>();

/** 停用/软删/交接路径调用：同进程缓存即时失效（跨进程由 30s TTL 兜底） */
export function invalidateAccountStatusCache(userId: string): void {
  if (userId) statusCache.delete(userId);
}

async function accountGate(
  prisma: PrismaClient,
  userId: string,
  cacheTtlMs: number = CACHE_TTL_MS,
): Promise<{ gate: AccountGate; fromCache: boolean }> {
  const now = Date.now();
  if (cacheTtlMs > 0) {
    const cached = statusCache.get(userId);
    if (cached && now - cached.checkedAt < cacheTtlMs) {
      // LRU：命中热键移至 Map 末尾，避免在容量淘汰时被先驱逐
      statusCache.delete(userId);
      statusCache.set(userId, cached);
      return { gate: cached, fromCache: true };
    }
  }

  let gate: AccountGate;
  try {
    const user = await prisma.userAccount.findUnique({
      where: { id: userId },
      select: { status: true, deletedAt: true, metadata: true },
    });
    // 与 authorizationSnapshotGuard / auth/route 对齐：账号不存在一律 fail-closed 拦截且不写入缓存
    if (!user) return { gate: MISSING_ACCOUNT, fromCache: false };
    gate = {
      credentialVersion: (user as any).metadata?.credentialVersion,
      blocked: user.status !== 'active' || user.deletedAt != null,
      revokedBeforeSec: sessionRevokedBeforeSec((user as any).metadata),
      mustChangePassword: (user as any).metadata?.forceChangePassword === true,
      passwordChangeReason: (user as any).metadata?.forceChangeReason,
    };
  } catch (e) {
    logger.warn('[accountStatusGuard] status query failed (fail-closed)', { error: (e as Error).message });
    throw e;
  }

  // LRU 淘汰：仅逐出最老键，保留热点账号缓存
  if (cacheTtlMs > 0 && CACHE_MAX_ENTRIES > 0) {
    statusCache.delete(userId);
    while (statusCache.size >= CACHE_MAX_ENTRIES) {
      const oldestKey = statusCache.keys().next().value;
      if (oldestKey === undefined) break;
      statusCache.delete(oldestKey);
    }
    statusCache.set(userId, { ...gate, checkedAt: now });
  }
  return { gate, fromCache: false };
}

export interface AccountStatusGuardOptions {
  /** 进程内状态缓存 TTL（默认 30s）；跨进程独立服务（如 8082 Mist）可设为 0 避免与 8081 写入口产生跨进程陈旧缓存。 */
  cacheTtlMs?: number;
}

/**
 * Express 中间件工厂：拦截非 active / 软删 / 不存在账号的未过期 JWT。
 * 匿名请求与验签失败请求直接放行（由下游 requireAuth/requirePermission 处理）。
 * DB 查询或守卫异常 fail-closed，返回 503 AUTHORIZATION_UNAVAILABLE。
 */
export function createAccountStatusGuard(prisma: PrismaClient, options: AccountStatusGuardOptions = {}) {
  const cacheTtlMs = options.cacheTtlMs ?? CACHE_TTL_MS;
  return async (req: Request, res: Response, next: NextFunction) => {
    const path = normalizedPath(req.originalUrl || req.url || '');
    // A stale passive cookie must not prevent fresh password authentication or revocation/recovery.
    if (isPublicSessionPath(path)) return next();
    const actor = extractActorFromRequest(req);
    if (!actor?.userId) return next();
    const allowedUnderForceChange = PASSWORD_CHANGE_ALLOWED.test(path)
      || (req.method === 'GET' && PASSWORD_CHANGE_ALLOWED_GET.test(path));
    const evaluateRejection = (gate: AccountGate): { status: number; clearCookie: boolean; body: Record<string, string> } | null => {
      if (gate.blocked) {
        return { status: 401, clearCookie: true, body: { error: 'ACCOUNT_DISABLED', message: '账号已被停用，访问已终止。' } };
      }
      if (typeof gate.credentialVersion === 'string' && gate.credentialVersion !== actor.credentialVersion) {
        return { status: 401, clearCookie: true, body: { error: 'SESSION_REVOKED', message: '密码已更新，请重新登录。' } };
      }
      if (gate.revokedBeforeSec > 0) {
        const token = pickRequestToken(req);
        const decoded = token ? (jwt.decode(token) as Record<string, unknown> | null) : null;
        const credentialIssuedAt = decoded?.credentialIssuedAt ?? actor.credentialIssuedAt;
        const iat = decoded?.iat ?? (actor as any).iat;
        const issuedAt = typeof credentialIssuedAt === 'number' && Number.isFinite(credentialIssuedAt)
          ? credentialIssuedAt
          : typeof iat === 'number' && Number.isFinite(iat)
            ? iat
            : undefined;
        if (typeof issuedAt === 'number' && issuedAt < gate.revokedBeforeSec) {
          return { status: 401, clearCookie: true, body: { error: 'SESSION_REVOKED', message: '登录已在所有设备退出，请重新登录。' } };
        }
      }
      if (gate.mustChangePassword && API_PATH.test(path) && !allowedUnderForceChange) {
        return { status: 403, clearCookie: false, body: { error: 'PASSWORD_CHANGE_REQUIRED', message: passwordChangeRequiredMessage(gate.passwordChangeReason) } };
      }
      return null;
    };
    try {
      let { gate, fromCache } = await accountGate(prisma, actor.userId, cacheTtlMs);
      let rejection = evaluateRejection(gate);
      // 命中进程内陈旧缓存且即将踢下线/清 Cookie 或阻断时，强制回查 DB 最新态并刷新缓存，
      // 根治 8081 改密/复启后 30 秒内切回 8082 Mist 被陈旧缓存误删新会话 Cookie。
      if (rejection && fromCache) {
        statusCache.delete(actor.userId);
        const fresh = await accountGate(prisma, actor.userId, 0);
        gate = fresh.gate;
        if (cacheTtlMs > 0 && CACHE_MAX_ENTRIES > 0 && gate !== MISSING_ACCOUNT) {
          statusCache.set(actor.userId, { ...gate, checkedAt: Date.now() });
        }
        rejection = evaluateRejection(gate);
      }
      if (rejection) {
        if (rejection.clearCookie) clearSessionCookie(res);
        return res.status(rejection.status).json(rejection.body);
      }
    } catch (e) {
      logger.warn('[accountStatusGuard] guard failed (fail-closed)', { error: (e as Error)?.message || String(e) });
      if (res.headersSent) return;
      res.set('Cache-Control', 'private, no-store');
      return res.status(503).json({
        error: 'AUTHORIZATION_UNAVAILABLE',
        code: 'AUTHORIZATION_UNAVAILABLE',
        message: '暂时无法核验账号状态，请稍后重试。',
      });
    }
    return next();
  };
}
