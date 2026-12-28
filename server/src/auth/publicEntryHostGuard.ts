import type { RequestHandler } from 'express';
import type { TokenPayload } from './service';
import { extractActorFromRequest } from './middleware';
import { publicEntryForHost, publicOriginAllowed } from '../shared/bambookPublicOrigins';
import { normalizeGuardPath } from './normalizeGuardPath';

export function createPublicEntryHostGuard(surface: 'main' | 'mist' = 'main'): RequestHandler {
  return (req, res, next) => {
    // Nginx forwards the original Host. X-Forwarded-Host is never an entry authority.
    const host = String(req.headers.host ?? ''), entry = publicEntryForHost(host);
    if (!entry) return next();
    const deny = (code: string, message: string) => res.status(403).set('Cache-Control', 'no-store').json({ ok: false, error: code, message });
    if (!publicOriginAllowed(host, req.headers.origin)) return deny('PUBLIC_ORIGIN_DENIED', '请从当前入口操作。');
    const isStateChanging = !['GET', 'HEAD', 'OPTIONS'].includes(String(req.method || 'GET').toUpperCase());
    if (isStateChanging && !req.headers.origin && typeof req.headers.referer === 'string' && req.headers.referer.trim()) {
      let refererOrigin = '';
      try { refererOrigin = new URL(req.headers.referer).origin; } catch { refererOrigin = 'null'; }
      if (!publicOriginAllowed(host, refererOrigin)) return deny('PUBLIC_ORIGIN_DENIED', '请从当前入口操作。');
    }
    const path = normalizeGuardPath(req.path);
    if (path === '/health' || path === '/mist/session' || path === '/auth/logout') return next();
    // 对 authorizationSnapshotGuard 豁免路径（如 /auth/companies、/auth/switch-company、/auth/send-code），
    // req.actor 尚未填充；此处回退使用纯 JWT 验签的 extractActorFromRequest（零查库、自动剔除 customer 令牌）还原主体归属。
    const actor = (req as typeof req & { actor?: TokenPayload }).actor ?? extractActorFromRequest(req) ?? undefined;
    if (entry === 'company') {
      if (/^\/platform(?:\/|$)/.test(path) || actor?.platformOnly || actor?.platformCompany) return deny('PLATFORM_ENTRY_ONLY', '请从平台管理入口操作。');
    } else {
      if (surface === 'mist') {
        if (/^\/ai\/platform-model(?:\/|$)/.test(path) && actor?.platformOnly && !actor.platformCompany) return next();
        return deny('COMPANY_ENTRY_ONLY', '请从公司入口操作。');
      }
      if (!/^\/(auth|platform|admin|hr)(?:\/|$)/.test(path)) return deny('COMPANY_ENTRY_ONLY', '请从公司入口操作。');
      if (/^\/auth\/register(?:\/|$)/.test(path)) return deny('COMPANY_ENTRY_ONLY', '请从公司入口注册。');
      if (/^\/auth\/send-code(?:\/|$)/.test(path)) {
        const bodyPurpose = req.body && typeof req.body === 'object' ? (req.body as { purpose?: unknown }).purpose : undefined;
        if (bodyPurpose !== 'change_email' || !actor || (!actor.platformOnly && !actor.platformCompany)) {
          return deny('COMPANY_ENTRY_ONLY', '请从公司入口注册。');
        }
      }
      if (actor && !actor.platformOnly && !actor.platformCompany) return deny('COMPANY_ENTRY_ONLY', '请从公司入口操作。');
    }
    next();
  };
}
