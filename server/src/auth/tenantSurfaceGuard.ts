import type { Request, Response, NextFunction } from 'express';
import type { TokenPayload } from './service';
import { normalizeGuardPath } from './normalizeGuardPath';

/** Old normalized-table modules have no tenant ownership: never expose them to company sessions. */
export function tenantSurfaceGuard(req: Request, res: Response, next: NextFunction) {
  const actor = (req as Request & { actor?: TokenPayload }).actor;
  const route = normalizeGuardPath(req.path);
  if (actor?.platformOnly && !/^\/(auth|platform)(\/|$)/.test(route) && route !== '/health') return res.status(403).json({ ok: false, error: 'COMPANY_SELECTION_REQUIRED', message: '请先选择公司再进入业务。' });
  if (!actor?.companyId) return next();
  // 公司设置通过平台配置接口读写；原始业务接口不作为平台后台的工作入口。
  if (actor.platformCompany && /^\/mist(\/|$)/.test(route)) return res.status(403).json({ ok: false, error: 'PLATFORM_COMPANY_ROUTE_UNAVAILABLE', message: '请从公司管理页面操作。' });
  if (/^\/(auth|platform|mist)(\/|$)/.test(route) || route === '/health') return next();
  if (/^\/admin\/(users|roles|audit-logs|order-approval-authorities)(\/|$)/.test(route)) return next();
  const method = (req.method || '').toUpperCase();
  // 权限目录为全平台共享字典：公司租户仅允许 GET 只读浏览，禁止写操作。
  if (method === 'GET' && /^\/admin\/permissions(\/|$)/.test(route)) return next();
  // 供应商承诺审批名单按公司 scope 存放（procurement/supplierCommitmentAuthority.ts）。
  if (/^\/v1\/procurement\/contracts\/approval-authority\/[^/]+\/[^/]+$/.test(route)) return next();
  // GET /hr/teams/:id/grants 已在 hr/route.ts + companyHrClient + teamShareService 完成公司隔离只读审计；/overview 及非 GET /grants 继续拦截。
  if (method === 'GET' && /^\/hr\/teams\/[^/]+\/grants$/.test(route)) return next();
  if (/^\/hr\/(personnel|departments|positions|teams|employees|employment-events)(\/|$)/.test(route) && !/\/(overview|grants)(\/|$)/.test(route)) return next();
  return res.status(403).json({ ok: false, error: 'TENANT_ROUTE_UNAVAILABLE', message: '此旧接口尚未支持公司隔离，请使用公司业务页面。' });
}
