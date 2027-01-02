import { createCompanyEmploymentService } from './companyEmploymentService';
import { companyHrClient } from './companyClient';
import { Router, Request, Response } from 'express';
import { createOrganizationDepartment, updateOrganizationDepartment, retireOrganizationDepartment, OrganizationError } from './organizationService';
import { addExistingTeamMember, listTeamMemberCandidates } from './teamMembershipService';
import { departmentBusinessAttributes } from './departmentBusinessAttributes';
import { PrismaClient,type Prisma,type Department } from '@prisma/client';
import { extractActorFromRequest } from '../auth/middleware';
import { currentCompanyId, currentPlatformCompanyContext } from '../auth/requestCompanyContext';
import { requirePermission } from '../auth/permissionGuard';
import { hasScope } from '../auth/permissionService';
import { createModuleAuthGuard } from '../auth/moduleGuard';
import { writeRouteAuditLog, actorIdFromRequest } from '../audit/routeAudit';
import { isSalaryAuditTargetType, summarizeSalaryAuditAfter } from '../audit/entityQuery';
import { createHrService, HrError, hrStatusForBareCode } from './hrService';
import { safeRouteError } from '../shared/routeError';
import { parseOptionalExpectedUpdatedAt } from '../shared/expectedUpdatedAt';
// ★ S4 任务3：订单金额口径收口到唯一真源（原写法裸用 quoteAmount，跳过真源②totalNet）
import { orderAmountOf } from '../shared/orderAmount';
import { invalidateTeamMembershipCache, createTeamShareService } from '../teams/teamShareService';
import { asyncHandler } from '../lib/asyncHandler';
import { getDataScopeRule, SYSTEM_ROLE_IDS } from '../_shared/rolePermissionMatrix';

type HRRouterOptions = {
  prisma: PrismaClient;
  /** 是否启用认证（默认 true，与历史行为一致：HR 路由始终要求 owner/admin JWT）。 */
  requireAuth?: boolean;
  /** 允许的 API-Key 集合（默认空集——HR 不接受 API-Key，仅 JWT）。 */
  apiKeys?: Set<string>;
};

const SALARY_STRUCTURE_ALLOWED_FIELDS = ['userId', 'baseSalary', 'positionAllowance', 'currency', 'effectiveFrom', 'note'] as const;
const PAYROLL_RUN_ALLOWED_FIELDS = ['period', 'note'] as const;
const PAYROLL_ITEM_ALLOWED_FIELDS = ['overtimePay', 'commission', 'bonus', 'deduction', 'note'] as const;

function pickChangedFields(body: unknown, allowedFields: readonly string[]): string[] {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return [];
  const allowed = new Set(allowedFields);
  return Object.keys(body as Record<string, unknown>).filter((key) => allowed.has(key));
}

function genId(prefix: string): string {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
}

function rejectInvalidInput(res: Response, failure: { message: string }, error = 'VALIDATION_FAILED') {
  const { message } = failure;
  return res.status(400).json({ ok: false, error, message });
}

function asOptionalQueryString(
  value: unknown,
  label: string,
  maxLen = 200,
): { ok: true; value: string | undefined } | { ok: false; message: string } {
  if (value === undefined) return { ok: true, value: undefined };
  if (typeof value !== 'string') {
    return { ok: false, message: `${label} 参数须为文本。` };
  }
  if (value.length > maxLen) {
    return { ok: false, message: `${label} 参数长度不能超过 ${maxLen} 个字符。` };
  }
  return { ok: true, value: value === '' ? undefined : value };
}

function parseOptionalQueryStrings<const K extends string>(
  query: Record<string, unknown>,
  keys: readonly K[],
  maxLen = 200,
): { ok: true; values: Record<K, string | undefined> } | { ok: false; message: string } {
  const values = {} as Record<K, string | undefined>;
  for (const key of keys) {
    const parsed = asOptionalQueryString(query[key], key, maxLen);
    if (!parsed.ok) return parsed;
    values[key] = parsed.value;
  }
  return { ok: true, values };
}

function parseOptionalPositiveIntQuery(
  value: unknown,
  label: string,
): { ok: true; value: number | undefined } | { ok: false; message: string } {
  if (value === undefined || value === '') return { ok: true, value: undefined };
  if (typeof value !== 'string' || !/^\d+$/.test(value.trim())) {
    return { ok: false, message: `${label} 须为正整数。` };
  }
  const n = Number(value.trim());
  if (!Number.isSafeInteger(n) || n < 1) {
    return { ok: false, message: `${label} 须为正整数。` };
  }
  return { ok: true, value: n };
}

function validateOptionalLeaderId(
  leaderId: unknown,
): { ok: true; value: string | null | undefined } | { ok: false; message: string } {
  if (leaderId === undefined) return { ok: true, value: undefined };
  if (leaderId === null) return { ok: true, value: null };
  if (typeof leaderId !== 'string') {
    return { ok: false, message: '负责人 ID 须为文本。' };
  }
  const trimmed = leaderId.trim();
  if (trimmed.length > 200) {
    return { ok: false, message: '负责人 ID 长度不能超过 200 个字符。' };
  }
  return { ok: true, value: trimmed || null };
}

export function createHRRouter(options: HRRouterOptions) {
  const router = Router();
  const prisma = companyHrClient(options.prisma);
  const teamShareSvc = createTeamShareService(prisma);

  const isAssignableDepartment = async (id: unknown, dbClient: any = prisma) => {
    if (typeof id !== 'string' || !id) return false;
    const client = typeof dbClient?.department?.findUnique === 'function' ? dbClient : prisma;
    const department = await client.department.findUnique({ where: { id } });
    return !!department?.parentId && department.status === 'active';
  };

  const requireAuth = options.requireAuth ?? true;
  const apiKeys = options.apiKeys ?? new Set<string>();

  // 统一认证守卫：JWT（走 jwt.verify 验签）优先，API-Key 次之
  router.use(createModuleAuthGuard({ requireAuth, apiKeys }));

  // 纵深防御（CM2-01）：未选公司的平台会话（platformOnly）、Agent 凭据或空白/非法公司上下文禁止访问任何人事实体与团队接口。
  router.use((req, res, next) => {
    const actor = (req as any).actor;
    if ((req as any).authSource === 'api-key') {
      return res.status(403).json({ ok: false, error: 'FORBIDDEN', message: '人事管理接口仅允许本人登录会话操作。' });
    }
    if (!actor) return next();
    if (actor.actorKind === 'agent') {
      return res.status(403).json({ ok: false, error: 'FORBIDDEN', message: '人事管理接口仅允许本人登录会话操作。' });
    }
    if (actor.platformOnly === true) {
      return res.status(403).json({ ok: false, error: 'FORBIDDEN', message: '请先选择公司再访问人事管理。' });
    }
    const invalidCompanyType = actor.companyId !== undefined && actor.companyId !== null && typeof actor.companyId !== 'string';
    const blankCompany = actor.companyId === null || (typeof actor.companyId === 'string' && !actor.companyId.trim());
    const hasPlatformCompany = actor.platformCompany !== undefined && actor.platformCompany !== null;
    const enteredCompany = typeof actor.platformCompany?.companyId === 'string' ? actor.platformCompany.companyId.trim() : '';
    const invalidEntered = hasPlatformCompany && !enteredCompany;
    const splitOrMismatch = hasPlatformCompany && !(typeof actor.companyId === 'string' && actor.companyId.trim() === enteredCompany);
    if (invalidCompanyType || blankCompany || invalidEntered || splitOrMismatch) {
      return res.status(403).json({ ok: false, error: 'TENANT_ROUTE_UNAVAILABLE', message: '公司上下文无效，请重新选择公司。' });
    }
    return next();
  });

  // W-C 七角色走查收口（族 C 同型 HR 死胡同修复）：
  // 原全局 requireRole('owner','admin') 使 FINANCE（legacy finance∉组）持 hr:read 仍全端点 403。
  // 按矩阵真源改 scope 门：GET → hr:read（FINANCE/ADMIN 持有），写 → hr:write（ADMIN 持有，
  // §6.6 人事管理归总领导；SuperAdmin 经 hasPermission 特判全通）；
  // GET /teams/mine 按小组与业务数据共享 §6 文档放开给任何登录用户（团队共享基础）。
  if (requireAuth) {
    const requireHrRead = requirePermission('hr:read');
    const requireHrWrite = requirePermission('hr:write');
    router.use((req, res, next) => {
      if (req.method === 'GET' && req.path === '/teams/mine') return next();
      return (req.method === 'GET' ? requireHrRead : requireHrWrite)(req, res, next);
    });
    // K1 工资保密门禁（批次二）：薪酬明细接口（薪资结构/工资单/工资明细）在
    // hr:read|write 之上叠加 sensitive:salary 敏感 scope——矩阵真源仅 SuperAdmin +
    // 被显式授权的指定 HR 持有；FINANCE（hr:read）与 ADMIN（hr:read|write）均未授予，
    // 越权访问一律 403 INSUFFICIENT_SCOPE。
    router.use(
      ['/salary-structures', '/payroll-runs', '/payroll-items'],
      requirePermission('sensitive:salary'),
    );
  }

  router.use(['/projects', '/assignments'], (_req, res) => {
    res.status(410).json({ ok: false, error: 'FEATURE_RETIRED', message: '当前版本不提供项目和项目任务功能。' });
  });

  const actorRoleMatchesCompany = (role: unknown, actorCompanyId: string): string => {
    if (typeof role !== 'string') return '';
    const trimmed = role.trim();
    if (!trimmed) return '';
    const at = trimmed.indexOf('@');
    if (at >= 0) {
      const code = trimmed.slice(0, at);
      const suffix = trimmed.slice(at + 1);
      return actorCompanyId && suffix === actorCompanyId ? code : '';
    }
    return trimmed;
  };
  const isGlobalTeamAdmin = (actor: ReturnType<typeof extractActorFromRequest>): boolean => {
    if (!requireAuth && !actor) return true;
    if (!actor) return false;
    if ((actor as { actorKind?: string }).actorKind === 'agent') return false;
    if ((actor as { platformOnly?: boolean }).platformOnly === true) return false;
    if ((actor as { authorizationLoaded?: boolean }).authorizationLoaded === false) return false;
    if (actor.companyId === null || (typeof actor.companyId === 'string' && !actor.companyId.trim())) return false;
    const actorCompanyId = typeof actor.companyId === 'string' ? actor.companyId.trim() : '';
    const rawCtx = currentCompanyId();
    if (rawCtx === null) return false;
    if (typeof rawCtx === 'string') {
      const ctxCompanyId = rawCtx.trim();
      if (!ctxCompanyId || actorCompanyId !== ctxCompanyId) return false;
    }
    const ceiling = (actor as { permissionCeiling?: unknown }).permissionCeiling;
    if (Array.isArray(ceiling) && !ceiling.includes('*') && !ceiling.includes('users:admin')) return false;
    if (actor.globalBusinessScope === true) return true;
    const roleTokens = [...(actor.roles ?? []), ...(actor.roleIds ?? [])];
    if (roleTokens.some(r => {
      const code = actorRoleMatchesCompany(r, actorCompanyId);
      return code === 'owner' || code === 'admin' || code === SYSTEM_ROLE_IDS.SUPER_ADMIN || code === SYSTEM_ROLE_IDS.ADMIN;
    })) return true;
    if (hasScope(actor, 'users:admin') || (!Array.isArray(ceiling) && actor.permissions?.includes('*'))) return true;
    return false;
  };
  const managedDepartmentIdsOf = async (actor: NonNullable<ReturnType<typeof extractActorFromRequest>>, dbClient: any): Promise<Set<string>> => {
    if (actor.companyId === null || (typeof actor.companyId === 'string' && !actor.companyId.trim())) return new Set();
    const allowed = new Set(
      (actor.departmentIds ?? []).filter(
        (d): d is string => typeof d === 'string' && d.trim().length > 0 && d.trim() !== 'company',
      ),
    );
    if (allowed.size === 0 || typeof dbClient.department?.findMany !== 'function') return allowed;
    const actorCompanyId = typeof actor.companyId === 'string' ? actor.companyId.trim() : '';
    const rows: Array<{ id: string; parentId: string | null }> = await dbClient.department.findMany({
      where: { status: 'active', ...(actorCompanyId ? { companyId: actorCompanyId } : {}) },
      select: { id: true, parentId: true },
      take: 2000,
    });
    for (let grew = true; grew;) {
      grew = false;
      for (const d of rows) {
        if (d.parentId && allowed.has(d.parentId) && !allowed.has(d.id)) {
          allowed.add(d.id);
          grew = true;
        }
      }
    }
    return allowed;
  };
  const departmentAuthority=(req:Request)=>{const actor=extractActorFromRequest(req);return{canAssignHead:!!actor&&hasScope(actor,'users:admin')};};
  const departmentAudit=(req:Request,action:'create'|'edit'|'retire')=>async(tx:Prisma.TransactionClient,before:Department|null,after:Record<string,unknown>)=>{
    await writeRouteAuditLog({prisma:tx,actorId:actorIdFromRequest(req),companyId:extractActorFromRequest(req)?.companyId,source:`route:hr:${action}_department`,operation:`${action}_department`,targetType:'Department',targetId:before?.id||(after as Department).id,before,after,ip:req.ip||null});
  };
  router.post('/departments', asyncHandler(async (req, res) => {
    try {
      const actor = extractActorFromRequest(req);
      if (actor && !isGlobalTeamAdmin(actor)) {
        return res.status(403).json({ ok: false, error: 'FORBIDDEN', message: '新增部门需要公司组织管理权限。' });
      }
      const department = await createOrganizationDepartment(prisma, req.body || {},{...departmentAuthority(req),audit:departmentAudit(req,'create')});
      res.json({ ok: true, department });
    } catch (error) {
      if (error instanceof OrganizationError) return res.status(error.status).json({ ok: false, error: error.code || 'VALIDATION_FAILED', message: error.message });
      const result = safeRouteError(error, { fallbackCode: 'HR_DEPARTMENT_CREATE_FAILED' });
      res.status(result.status).json({ ok: false, error: result.code, message: result.message });
    }
  }));

  for (const action of ['edit', 'retire'] as const) {
    router[action === 'edit' ? 'patch' : 'post'](`/departments/:id${action === 'retire' ? '/retire' : ''}`, asyncHandler(async (req, res) => {
      try {
        const actor = extractActorFromRequest(req);
        const body = req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body as Record<string, unknown> : {};
        if (actor && !isGlobalTeamAdmin(actor)) {
          if (action === 'retire') {
            return res.status(403).json({ ok: false, error: 'FORBIDDEN', message: '裁撤或合并部门需要公司组织管理权限。' });
          }
          if (Object.prototype.hasOwnProperty.call(body, 'businessAttributes') || Object.prototype.hasOwnProperty.call(body, 'parentId')) {
            return res.status(403).json({ ok: false, error: 'FORBIDDEN', message: '调整部门业务属性或上级归属需要公司组织管理权限。' });
          }
        }
        const authorizeDepartment = action === 'edit' && actor && !isGlobalTeamAdmin(actor)
          ? async (tx: Prisma.TransactionClient, current: Department) => {
              const allowed = await managedDepartmentIdsOf(actor, tx);
              if (!allowed.has(current.id)) {
                throw new OrganizationError('无权修改非本人所辖部门。', 403, 'FORBIDDEN');
              }
            }
          : undefined;
        const options={...departmentAuthority(req),...(authorizeDepartment ? { authorizeDepartment } : {}),audit:departmentAudit(req,action)};
        const result = action === 'edit' ? await updateOrganizationDepartment(prisma, req.params.id, req.body || {},options) : await retireOrganizationDepartment(prisma, req.params.id, req.body || {},options);
        invalidateTeamMembershipCache();
        res.json({ ok: true, result });
      } catch (error) {
        if (error instanceof OrganizationError) return res.status(error.status).json({ ok: false, error: error.code || 'VALIDATION_FAILED', message: error.message });
        const result = safeRouteError(error, { fallbackCode: 'HR_DEPARTMENT_UPDATE_FAILED' });
        res.status(result.status).json({ ok: false, error: result.code, message: result.message });
      }
    }));
  }

  router.post('/personnel', (_req, res) => res.status(410).json({ ok: false, error: 'ACCOUNT_CREATION_MOVED', message: '请在管理后台创建用户，或审批注册申请；HR 仅维护已有账号的人员归属。' }));

  // ════════════════════════════════════════════
  // Personnel Overview (aggregated from UserAccount)
  // ════════════════════════════════════════════
  router.get('/personnel', asyncHandler(async (req: Request, res: Response) => {
    try {
      // 查询条件：未软删 或 停用（status='disabled'）。
      // 已抹除个人数据(metadata.erased/deletionMode='erase-personal-data')的用户
      // 仍会命中 status='disabled' 分支，因此查询后需再次过滤 metadata,
      // 与 admin/route.ts L91-L94 保持一致 — 设计真源:
      // docs/design/04-模块设计/08-设置与后台/Settings-设置/管理后台AdminPanel.md L264-275
      // 「抹除个人数据(deletionMode='erase-personal-data')：从列表过滤，数据保留但不可见」
      const companyId = extractActorFromRequest(req)?.companyId;
      let rawPeople: Array<{
        id: string;
        displayName: string;
        email: string | null;
        avatarUrl?: string | null;
        status: string;
        passwordHash?: string | null;
        metadata?: unknown;
        roles: Array<{ roleId: string; role: { name: string }; departmentId?: string | null; department?: { name: string } | null }>;
        primaryDeptId: string | null;
        primaryDepartment: { name: string } | null;
        lastLoginAt: Date | null;
        createdAt: Date;
      }>;
      if (companyId) {
        const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
        const companyPeople = await options.prisma.userAccount.findMany({
          where: { companyMembers: { some: { companyId, status: { in: ['active', 'suspended'] } } } },
          include: {
            roles: {
              where: { role: { companyId } },
              include: { role: true, department: true },
              orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
            },
            companyMembers: { where: { companyId }, select: { status: true } },
          },
          orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
          take: 500,
        });
        rawPeople = companyPeople.map(u => {
          const sortedRoles = [...u.roles].sort((a, b) =>
            Number(!!b.departmentId) - Number(!!a.departmentId)
            || cmp(a.roleId, b.roleId)
            || cmp(a.departmentId ?? '', b.departmentId ?? ''),
          );
          return {
            ...u,
            roles: sortedRoles,
            primaryDeptId: sortedRoles[0]?.departmentId ?? null,
            primaryDepartment: sortedRoles[0]?.department ?? null,
            status: u.companyMembers[0]?.status === 'suspended' ? 'disabled' : u.status,
          };
        });
      } else {
        rawPeople = await prisma.userAccount.findMany({
          where: {
            OR: [{ deletedAt: null }, { status: 'disabled' }],
          },
          include: {
            roles: { include: { role: true } },
            primaryDepartment: true,
          },
          orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
          take: 500,
        });
      }
      const users = rawPeople.filter(u => {
        const metadata = (u.metadata || {}) as any;
        // 'system' 是审计外键哨兵账号，不是人员。
        return u.id !== 'system' && u.status !== 'pending' && !metadata.personnelOnly && !!u.passwordHash && !metadata.erased && metadata.deletionMode !== 'erase-personal-data';
      });

      const departments = await prisma.department.findMany({
        where: { status: 'active' },
        orderBy: [{ name: 'asc' }, { id: 'asc' }],
        take: 1000,
      });

      // 公司岗位 = 权限角色；旧 JobPosition 只用于显示历史在职变动里的原岗位名称。
      const jobs = companyId ? await options.prisma.role.findMany({ where: { companyId }, select: { id: true, name: true }, orderBy: [{ name: 'asc' }, { id: 'asc' }], take: 1000 }) : [];
      const legacy = companyId ? await options.prisma.jobPosition.findMany({ where: { department: { companyId } }, select: { id: true, title: true }, orderBy: { id: 'asc' }, take: 1000 }) : [];

      res.json({
        ok: true,
        personnel: users.map(u => ({
          id: u.id,
          displayName: u.displayName,
          email: u.email,
          avatarUrl: (u as any).avatarUrl || null,
          status: u.status,
          roles: u.roles.map(ur => ur.role.name),
          roleIds: u.roles.map(ur => ur.roleId),
          departmentId: u.primaryDeptId,
          department: u.primaryDepartment?.name || null,
          lastLoginAt: u.lastLoginAt,
          createdAt: u.createdAt,
        })),
        departments: departments.map(d => ({
          id: d.id,
          name: d.name,
          parentId: d.parentId,
          headId: d.headId,
          updatedAt: d.updatedAt,
          status: d.status,
          businessAttributes: departmentBusinessAttributes(d),
        })),
        jobs,
        positionNames: Object.fromEntries([...legacy.map(p => [p.id, p.title]), ...jobs.map(j => [j.id, j.name])]),
      });
    } catch (err: any) {
      const r = safeRouteError(err, { fallbackCode: 'HR_PERSONNEL_FETCH_FAILED' });
      res.status(r.status).json({ ok: false, error: r.code, message: r.message });
    }
  }));

  // ════════════════════════════════════════════
  // Job Positions CRUD
  // ════════════════════════════════════════════
  // 岗位已与账号权限角色合并：岗位在“公司管理 · 岗位与权限”维护，调岗在员工在职变动中办理。
  router.all(['/positions', '/positions/:id'], (_req, res) => res.status(410).json({ ok: false, error: 'POSITIONS_MERGED', message: '岗位已并入“岗位与权限”，请在公司管理中维护。' }));

  // ════════════════════════════════════════════
  // Teams CRUD
  // ════════════════════════════════════════════
  router.get('/teams', async (_req: Request, res: Response) => {
    try {
      const teams = await prisma.team.findMany({
        where: { deletedAt: null },
        include: {
          department: true,
          members: { orderBy: { id: 'asc' }, take: 501 },
        },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        take: 500,
      });
      if (teams.some(t => Array.isArray(t.members) && t.members.length > 500)) {
        return res.status(503).json({ ok: false, error: 'HR_TEAM_MEMBER_CAP_EXCEEDED', message: '单个小组成员数量超出单次安全查询上限，请联系管理员分批核对。' });
      }
      const activeMemberUserIds = [...new Set(teams.flatMap(t => t.members.filter(m => !m.leftAt).map(m => m.userId)))].sort();
      if (activeMemberUserIds.length > 5000) {
        return res.status(503).json({ ok: false, error: 'HR_TEAM_MEMBER_CAP_EXCEEDED', message: '小组成员总数超出单次安全查询上限，请缩小范围后重试。' });
      }
      // companyHrClient 自动按当前公司 active 成员过滤 userAccount，与 /teams/mine 口径一致。
      const activeUsers: Array<{ id: string }> = [];
      for (let i = 0; i < activeMemberUserIds.length; i += 200) {
        const chunk = activeMemberUserIds.slice(i, i + 200);
        const batch = await prisma.userAccount.findMany({
          where: { id: { in: chunk }, status: 'active', deletedAt: null },
          select: { id: true },
          orderBy: { id: 'asc' },
          take: chunk.length,
        });
        activeUsers.push(...batch);
      }
      const activeUserSet = new Set(activeUsers.map((u: any) => u.id));
      res.json({
        ok: true,
        teams: teams.map(t => {
          const activeMembers = t.members.filter(m => !m.leftAt && activeUserSet.has(m.userId));
          return {
            id: t.id,
            name: t.name,
            description: t.description,
            leaderId: t.leaderId,
            departmentId: t.departmentId,
            department: t.department?.name || null,
            businessAttributes: departmentBusinessAttributes(t.department),
            status: t.status,
            memberCount: activeMembers.length,
            // 成员明细（含在组成员与已退出标记；已停用/暂停的在组成员不返回）——组详情的成员区/添加人过滤依赖此数组
            members: t.members.filter(m => m.leftAt || activeUserSet.has(m.userId)).map(m => ({ id: m.id, userId: m.userId, role: m.role, leftAt: m.leftAt })),
            createdAt: t.createdAt,
            updatedAt: t.updatedAt,
          };
        }),
      });
    } catch (err: any) {
      const r = safeRouteError(err, { fallbackCode: 'HR_TEAMS_FETCH_FAILED' });
      res.status(r.status).json({ ok: false, error: r.code, message: r.message });
    }
  });

  function validateTeamNameAndDescription(
    name: unknown,
    description: unknown,
    options: { nameRequired: boolean },
  ): { ok: true; normalizedName?: string; normalizedDescription?: string | null } | { ok: false; message: string } {
    let normalizedName: string | undefined;
    if (options.nameRequired || name !== undefined) {
      if (typeof name !== 'string' || !name.trim()) {
        return { ok: false, message: '小组名称不能为空。' };
      }
      normalizedName = name.trim();
      if (normalizedName.length > 100) {
        return { ok: false, message: '小组名称不能超过 100 个字符。' };
      }
    }
    let normalizedDescription: string | null | undefined;
    if (description !== undefined) {
      if (description === null) {
        normalizedDescription = null;
      } else {
        if (typeof description !== 'string') {
          return { ok: false, message: '小组说明须为文本。' };
        }
        const trimmedDescription = description.trim();
        if (trimmedDescription.length > 200) {
          return { ok: false, message: '小组说明不能超过 200 个字符。' };
        }
        normalizedDescription = trimmedDescription || null;
      }
    }
    return { ok: true, normalizedName, normalizedDescription };
  }

  router.post('/teams', async (req: Request, res: Response) => {
    try {
      const { name, description, leaderId, departmentId } = req.body || {};
      const fieldCheck = validateTeamNameAndDescription(name, description, { nameRequired: true });
      if (!fieldCheck.ok) {
        return rejectInvalidInput(res, fieldCheck);
      }
      const leaderCheck = validateOptionalLeaderId(leaderId);
      if (!leaderCheck.ok) {
        return rejectInvalidInput(res, leaderCheck);
      }
      const actor = extractActorFromRequest(req);
      const companyId = actor?.companyId;
      const runTeamCreate = async (dbClient: any) => {
        if (companyId) {
          const isPlatformActor = Boolean(currentPlatformCompanyContext()?.companyId === companyId);
          let lockedCompanyStatus: string | undefined;
          if (typeof dbClient.$queryRaw === 'function') {
            const companyRows = await dbClient.$queryRaw`SELECT "id", "status" FROM "Company" WHERE "id" = ${companyId}::uuid FOR NO KEY UPDATE`;
            if (Array.isArray(companyRows) && companyRows.length > 0 && typeof companyRows[0]?.status === 'string') {
              lockedCompanyStatus = companyRows[0].status;
            }
          }
          if (!isPlatformActor) {
            if (lockedCompanyStatus !== undefined) {
              if (lockedCompanyStatus !== 'active') {
                return { status: 409, body: { ok: false, error: 'COMPANY_INACTIVE', message: '公司已停用或不存在，无法新建小组。' } };
              }
            } else if (typeof dbClient.company?.findUnique === 'function') {
              const companyRow = await dbClient.company.findUnique({ where: { id: companyId }, select: { status: true } });
              if (!companyRow || (companyRow.status !== undefined && companyRow.status !== 'active')) {
                return { status: 409, body: { ok: false, error: 'COMPANY_INACTIVE', message: '公司已停用或不存在，无法新建小组。' } };
              }
            }
          }
        }
        if (typeof dbClient.$queryRaw === 'function') {
          if (departmentId) {
            if (companyId) {
              await dbClient.$queryRaw`SELECT "id" FROM "Department" WHERE "id" = ${departmentId} AND "companyId" = ${companyId}::uuid FOR SHARE`;
            } else {
              await dbClient.$queryRaw`SELECT "id" FROM "Department" WHERE "id" = ${departmentId} FOR SHARE`;
            }
          }
          if (leaderCheck.value) {
            if (companyId) {
              await dbClient.$queryRaw`SELECT "id" FROM "UserAccount" WHERE "id" = ${leaderCheck.value} AND "deletedAt" IS NULL AND "id" IN (SELECT "userId" FROM "CompanyMember" WHERE "companyId" = ${companyId}::uuid) FOR NO KEY UPDATE`;
            } else {
              await dbClient.$queryRaw`SELECT "id" FROM "UserAccount" WHERE "id" = ${leaderCheck.value} AND "deletedAt" IS NULL FOR NO KEY UPDATE`;
            }
          }
        }
        if (!(await isAssignableDepartment(departmentId, dbClient))) {
          return { status: 400, body: { ok: false, error: 'VALIDATION_FAILED', message: '请选择所属部门，不能直接归属公司。' } };
        }
        if (actor && !isGlobalTeamAdmin(actor)) {
          const allowedDepts = await managedDepartmentIdsOf(actor, dbClient);
          if (!departmentId || allowedDepts.size === 0 || !allowedDepts.has(departmentId)) {
            return { status: 403, body: { ok: false, error: 'FORBIDDEN', message: '无权在非本人所属部门下新建小组。' } };
          }
          if (leaderCheck.value && leaderCheck.value === actor.userId) {
            return { status: 403, body: { ok: false, error: 'FORBIDDEN', message: '不能将本人设为小组组长，请由管理员或总经理操作。' } };
          }
        }
        if (leaderCheck.value && departmentId && typeof dbClient.userRole?.findFirst === 'function') {
          const leaderInDept = await dbClient.userRole.findFirst({
            where: { userId: leaderCheck.value, departmentId },
            select: { id: true, user: { select: { status: true, deletedAt: true } } },
          });
          if (!leaderInDept) {
            return { status: 400, body: { ok: false, error: 'VALIDATION_FAILED', message: '组长必须隶属于该小组所属部门。' } };
          }
          if (leaderInDept.user && (leaderInDept.user.status !== 'active' || (leaderInDept.user.deletedAt !== null && leaderInDept.user.deletedAt !== undefined))) {
            return { status: 400, body: { ok: false, error: 'VALIDATION_FAILED', message: '组长账号已停用或已删除，不能指派为组长。' } };
          }
          if (companyId && (typeof dbClient.companyMember?.findFirst === 'function' || typeof dbClient.companyMember?.findUnique === 'function')) {
            const member = typeof dbClient.companyMember?.findFirst === 'function'
              ? await dbClient.companyMember.findFirst({
                  where: { companyId, userId: leaderCheck.value },
                  select: { status: true },
                })
              : await dbClient.companyMember.findUnique({
                  where: { companyId_userId: { companyId, userId: leaderCheck.value } },
                  select: { status: true },
                });
            if (!member || member.status !== 'active') {
              return { status: 400, body: { ok: false, error: 'VALIDATION_FAILED', message: '组长在当前公司未处于在用状态，不能指派为组长。' } };
            }
          }
          if (companyId && typeof dbClient.employeeProfile?.findFirst === 'function') {
            const prof = await dbClient.employeeProfile.findFirst({
              where: { companyId, userId: leaderCheck.value, deletedAt: null },
              select: { employmentStatus: true },
            });
            if (prof && ['Resigned', 'Terminated', 'Suspended'].includes(prof.employmentStatus)) {
              return { status: 400, body: { ok: false, error: 'VALIDATION_FAILED', message: '离职或停职员工不能指派为组长。' } };
            }
          }
        }
        const team = await dbClient.team.create({
          data: {
            id: genId('team'),
            name: fieldCheck.normalizedName!,
            description: fieldCheck.normalizedDescription ?? null,
            leaderId: leaderCheck.value ?? null,
            departmentId: departmentId || null,
          },
        });
        return { status: 200, team };
      };
      const outcome = typeof prisma.$transaction === 'function'
        ? await prisma.$transaction(tx => runTeamCreate(tx))
        : await runTeamCreate(prisma);
      if (outcome.status !== 200 || !outcome.team) {
        return res.status(outcome.status).json(outcome.body);
      }
      const team = outcome.team;
      invalidateTeamMembershipCache();
      await writeRouteAuditLog({
        prisma,
        actorId: actorIdFromRequest(req),
        companyId: extractActorFromRequest(req)?.companyId,
        source: 'route:hr:create_team',
        operation: 'create_team',
        targetType: 'Team',
        targetId: team.id,
        after: { id: team.id, name: team.name, leaderId: team.leaderId, departmentId: team.departmentId },
        ip: req.ip || null,
      });
      res.json({ ok: true, team });
    } catch (err: any) {
      const r = safeRouteError(err, { fallbackCode: 'HR_TEAM_CREATE_FAILED' });
      res.status(r.status).json({ ok: false, error: r.code, message: r.message });
    }
  });

  function extractDissolveExpectedUpdatedAt(req: Request): { ok: true; value: unknown } | { ok: false; message: string } {
    const bodyObj = req.body && typeof req.body === 'object' && !Array.isArray(req.body)
      ? (req.body as Record<string, unknown>)
      : null;
    const hasBody = !!bodyObj && Object.prototype.hasOwnProperty.call(bodyObj, 'expectedUpdatedAt') && bodyObj.expectedUpdatedAt !== undefined;
    const queryObj = req.query && typeof req.query === 'object'
      ? (req.query as Record<string, unknown>)
      : null;
    const hasQuery = !!queryObj && Object.prototype.hasOwnProperty.call(queryObj, 'expectedUpdatedAt') && queryObj.expectedUpdatedAt !== undefined;
    if (hasBody && hasQuery) {
      return { ok: false, message: '请勿同时在请求体和查询参数中传入 expectedUpdatedAt。' };
    }
    if (hasBody) return { ok: true, value: bodyObj!.expectedUpdatedAt };
    if (hasQuery) return { ok: true, value: queryObj!.expectedUpdatedAt };
    return { ok: true, value: undefined };
  }

  router.patch('/teams/:id', async (req: Request, res: Response) => {
    try {
      const { id } = req.params;
      const { name, description, leaderId, departmentId, status, expectedUpdatedAt } = req.body || {};
      const parsedVersion = parseOptionalExpectedUpdatedAt(expectedUpdatedAt);
      if (!parsedVersion.ok) {
        return res.status(400).json({ ok: false, error: 'INVALID_INPUT', message: 'expectedUpdatedAt 格式不正确。' });
      }
      const expectedDate = parsedVersion.date;
      if (typeof status === 'string' && status.trim().toLowerCase() === 'dissolved') {
        return res.status(400).json({ ok: false, error: 'VALIDATION_FAILED', message: '解散小组请使用解散接口，不能通过修改状态直接解散。' });
      }
      let normalizedStatus: string | undefined;
      if (status !== undefined) {
        const trimmedStatus = typeof status === 'string' ? status.trim() : '';
        if (trimmedStatus !== 'active' && trimmedStatus !== 'inactive') {
          return res.status(400).json({ ok: false, error: 'VALIDATION_FAILED', message: '小组状态无效，仅支持 active 或 inactive。' });
        }
        normalizedStatus = trimmedStatus;
      }
      const fieldCheck = validateTeamNameAndDescription(name, description, { nameRequired: false });
      if (!fieldCheck.ok) {
        return rejectInvalidInput(res, fieldCheck);
      }
      const leaderCheck = validateOptionalLeaderId(leaderId);
      if (!leaderCheck.ok) {
        return rejectInvalidInput(res, leaderCheck);
      }
      const normalizedName = fieldCheck.normalizedName;
      const actor = extractActorFromRequest(req);
      const companyId = actor?.companyId;
      const runTeamPatch = async (dbClient: any) => {
        if (companyId) {
          const isPlatformActor = Boolean(currentPlatformCompanyContext()?.companyId === companyId);
          let lockedCompanyStatus: string | undefined;
          if (typeof dbClient.$queryRaw === 'function') {
            const companyRows = await dbClient.$queryRaw`SELECT "id", "status" FROM "Company" WHERE "id" = ${companyId}::uuid FOR NO KEY UPDATE`;
            if (Array.isArray(companyRows) && companyRows.length > 0 && typeof companyRows[0]?.status === 'string') {
              lockedCompanyStatus = companyRows[0].status;
            }
          }
          if (!isPlatformActor) {
            if (lockedCompanyStatus !== undefined) {
              if (lockedCompanyStatus !== 'active') {
                return { status: 409, body: { ok: false, error: 'COMPANY_INACTIVE', message: '公司已停用或不存在，无法修改小组。' } };
              }
            } else if (typeof dbClient.company?.findUnique === 'function') {
              const companyRow = await dbClient.company.findUnique({ where: { id: companyId }, select: { status: true } });
              if (!companyRow || (companyRow.status !== undefined && companyRow.status !== 'active')) {
                return { status: 409, body: { ok: false, error: 'COMPANY_INACTIVE', message: '公司已停用或不存在，无法修改小组。' } };
              }
            }
          }
        }
        if (typeof dbClient.$queryRaw === 'function') {
          const preRows = companyId
            ? await dbClient.$queryRaw<Array<{ id: string; departmentId: string | null; leaderId: string | null }>>`
                SELECT "id", "departmentId", "leaderId" FROM "Team" WHERE "id" = ${id} AND "departmentId" IN (SELECT "id" FROM "Department" WHERE "companyId" = ${companyId}::uuid)
              `
            : await dbClient.$queryRaw<Array<{ id: string; departmentId: string | null; leaderId: string | null }>>`
                SELECT "id", "departmentId", "leaderId" FROM "Team" WHERE "id" = ${id}
              `;
          const pre = Array.isArray(preRows) ? preRows[0] : undefined;
          const deptIdsToLock = [...new Set([pre?.departmentId, departmentId].filter((v): v is string => typeof v === 'string' && v.length > 0))].sort();
          if (deptIdsToLock.length > 0) {
            if (companyId) {
              await dbClient.$queryRaw`SELECT "id" FROM "Department" WHERE "id" = ANY(${deptIdsToLock}::text[]) AND "companyId" = ${companyId}::uuid ORDER BY "id" ASC FOR SHARE`;
            } else {
              await dbClient.$queryRaw`SELECT "id" FROM "Department" WHERE "id" = ANY(${deptIdsToLock}::text[]) ORDER BY "id" ASC FOR SHARE`;
            }
          }
          const lockedRows = companyId
            ? await dbClient.$queryRaw<Array<{ id: string; departmentId: string | null; leaderId: string | null }>>`
                SELECT "id", "departmentId", "leaderId" FROM "Team" WHERE "id" = ${id} AND "departmentId" IN (SELECT "id" FROM "Department" WHERE "companyId" = ${companyId}::uuid) FOR NO KEY UPDATE
              `
            : await dbClient.$queryRaw<Array<{ id: string; departmentId: string | null; leaderId: string | null }>>`
                SELECT "id", "departmentId", "leaderId" FROM "Team" WHERE "id" = ${id} FOR NO KEY UPDATE
              `;
          const locked = Array.isArray(lockedRows) ? lockedRows[0] : undefined;
          if (locked?.departmentId && !deptIdsToLock.includes(locked.departmentId)) {
            return { status: 409, body: { ok: false, error: 'TEAM_VERSION_CONFLICT', message: '小组资料已更新，请重新打开后核对。' } };
          }
          const userIdsToLock = [...new Set([pre?.leaderId, locked?.leaderId, leaderCheck.value].filter((v): v is string => typeof v === 'string' && v.length > 0))].sort();
          if (userIdsToLock.length > 0) {
            if (companyId) {
              await dbClient.$queryRaw`SELECT "id" FROM "UserAccount" WHERE "id" = ANY(${userIdsToLock}::text[]) AND "deletedAt" IS NULL AND "id" IN (SELECT "userId" FROM "CompanyMember" WHERE "companyId" = ${companyId}::uuid) ORDER BY "id" ASC FOR NO KEY UPDATE`;
            } else {
              await dbClient.$queryRaw`SELECT "id" FROM "UserAccount" WHERE "id" = ANY(${userIdsToLock}::text[]) AND "deletedAt" IS NULL ORDER BY "id" ASC FOR NO KEY UPDATE`;
            }
          }
        }
        const existing = await dbClient.team.findFirst({ where: { id }, select: { id: true, status: true, deletedAt: true, updatedAt: true, departmentId: true, leaderId: true } });
        if (!existing) {
          return { status: 404, body: { ok: false, error: 'TEAM_NOT_FOUND', message: '小组不存在。' } };
        }
        if (actor && !isGlobalTeamAdmin(actor)) {
          const allowedDepts = await managedDepartmentIdsOf(actor, dbClient);
          if (allowedDepts.size === 0 || !existing.departmentId || !allowedDepts.has(existing.departmentId)) {
            return { status: 403, body: { ok: false, error: 'FORBIDDEN', message: '无权维护非本人所属部门的小组。' } };
          }
          if (departmentId !== undefined && (!departmentId || !allowedDepts.has(departmentId))) {
            return { status: 403, body: { ok: false, error: 'FORBIDDEN', message: '无权将小组调整至非本人所属部门。' } };
          }
          if (leaderCheck.value && leaderCheck.value === actor.userId && existing.leaderId !== actor.userId) {
            return { status: 403, body: { ok: false, error: 'FORBIDDEN', message: '不能将本人设为小组组长，请由管理员或总经理操作。' } };
          }
        }
        if ((existing.deletedAt !== null && existing.deletedAt !== undefined) || existing.status === 'dissolved') {
          return { status: 409, body: { ok: false, error: 'TEAM_DISSOLVED', message: '小组已解散，不能再修改。' } };
        }
        if (expectedDate !== undefined) {
          if (!(existing.updatedAt instanceof Date) || !Number.isFinite(existing.updatedAt.getTime()) || existing.updatedAt.getTime() !== expectedDate.getTime()) {
            return { status: 409, body: { ok: false, error: 'TEAM_VERSION_CONFLICT', message: '小组资料已更新，请重新打开后核对。' } };
          }
        }
        if (departmentId !== undefined && !(await isAssignableDepartment(departmentId, dbClient))) {
          return { status: 400, body: { ok: false, error: 'VALIDATION_FAILED', message: '请选择所属部门，不能直接归属公司。' } };
        }
        const effectiveDeptId = departmentId !== undefined ? (departmentId || null) : existing.departmentId;
        const effectiveLeaderId = leaderCheck.value !== undefined ? leaderCheck.value : existing.leaderId;
        if ((leaderCheck.value !== undefined || departmentId !== undefined) && effectiveLeaderId && effectiveDeptId && typeof dbClient.userRole?.findFirst === 'function') {
          const leaderInDept = await dbClient.userRole.findFirst({
            where: { userId: effectiveLeaderId, departmentId: effectiveDeptId },
            select: { id: true, user: { select: { status: true, deletedAt: true } } },
          });
          if (!leaderInDept) {
            return { status: 400, body: { ok: false, error: 'VALIDATION_FAILED', message: '组长必须隶属于该小组所属部门。' } };
          }
          if (leaderInDept.user && (leaderInDept.user.status !== 'active' || (leaderInDept.user.deletedAt !== null && leaderInDept.user.deletedAt !== undefined))) {
            return { status: 400, body: { ok: false, error: 'VALIDATION_FAILED', message: '组长账号已停用或已删除，不能指派为组长。' } };
          }
          if (companyId && (typeof dbClient.companyMember?.findFirst === 'function' || typeof dbClient.companyMember?.findUnique === 'function')) {
            const member = typeof dbClient.companyMember?.findFirst === 'function'
              ? await dbClient.companyMember.findFirst({
                  where: { companyId, userId: effectiveLeaderId },
                  select: { status: true },
                })
              : await dbClient.companyMember.findUnique({
                  where: { companyId_userId: { companyId, userId: effectiveLeaderId } },
                  select: { status: true },
                });
            if (!member || member.status !== 'active') {
              return { status: 400, body: { ok: false, error: 'VALIDATION_FAILED', message: '组长在当前公司未处于在用状态，不能指派为组长。' } };
            }
          }
          if (companyId && typeof dbClient.employeeProfile?.findFirst === 'function') {
            const prof = await dbClient.employeeProfile.findFirst({
              where: { companyId, userId: effectiveLeaderId, deletedAt: null },
              select: { employmentStatus: true },
            });
            if (prof && ['Resigned', 'Terminated', 'Suspended'].includes(prof.employmentStatus)) {
              return { status: 400, body: { ok: false, error: 'VALIDATION_FAILED', message: '离职或停职员工不能指派为组长。' } };
            }
          }
        }
        const existingUpdatedAt = existing.updatedAt instanceof Date && Number.isFinite(existing.updatedAt.getTime())
          ? existing.updatedAt
          : null;
        const patchResult = await dbClient.team.updateMany({
          where: {
            id,
            deletedAt: null,
            status: { not: 'dissolved' },
            ...(expectedDate ? { updatedAt: expectedDate } : {}),
          },
          data: {
            ...(normalizedName !== undefined && { name: normalizedName }),
            ...(fieldCheck.normalizedDescription !== undefined && { description: fieldCheck.normalizedDescription }),
            ...(leaderCheck.value !== undefined && { leaderId: leaderCheck.value }),
            ...(departmentId !== undefined && { departmentId: departmentId || null }),
            ...(normalizedStatus !== undefined && { status: normalizedStatus }),
            ...(existingUpdatedAt ? { updatedAt: new Date(Math.max(Date.now(), existingUpdatedAt.getTime() + 1)) } : {}),
          },
        });
        if (patchResult.count === 0) {
          const latest = await dbClient.team.findFirst({ where: { id }, select: { id: true, status: true, deletedAt: true } });
          if (!latest) return { status: 404, body: { ok: false, error: 'TEAM_NOT_FOUND', message: '小组不存在。' } };
          if ((latest.deletedAt !== null && latest.deletedAt !== undefined) || latest.status === 'dissolved') {
            return { status: 409, body: { ok: false, error: 'TEAM_DISSOLVED', message: '小组已解散，不能再修改。' } };
          }
          if (expectedDate) {
            return { status: 409, body: { ok: false, error: 'TEAM_VERSION_CONFLICT', message: '小组资料已更新，请重新打开后核对。' } };
          }
          return { status: 409, body: { ok: false, error: 'TEAM_DISSOLVED', message: '小组已解散，不能再修改。' } };
        }
        if (leaderCheck.value !== undefined && leaderCheck.value !== existing.leaderId && typeof dbClient.teamMember?.updateMany === 'function') {
          await dbClient.teamMember.updateMany({
            where: {
              teamId: id,
              role: 'leader',
              leftAt: null,
              ...(leaderCheck.value ? { userId: { not: leaderCheck.value } } : {}),
            },
            data: { role: 'member' },
          });
        }
        const updated = await dbClient.team.findFirst({ where: { id } });
        if (!updated) {
          return { status: 404, body: { ok: false, error: 'TEAM_NOT_FOUND', message: '小组不存在。' } };
        }
        return { status: 200, updated };
      };
      const outcome = typeof prisma.$transaction === 'function'
        ? await prisma.$transaction(tx => runTeamPatch(tx))
        : await runTeamPatch(prisma);
      if (outcome.status !== 200 || !outcome.updated) {
        return res.status(outcome.status).json(outcome.body);
      }
      const updated = outcome.updated;
      await writeRouteAuditLog({
        prisma,
        actorId: actorIdFromRequest(req),
        companyId: extractActorFromRequest(req)?.companyId,
        source: 'route:hr:update_team',
        operation: 'update_team',
        targetType: 'Team',
        targetId: id,
        after: { id: updated.id, name: updated.name, status: updated.status, leaderId: updated.leaderId },
        ip: req.ip || null,
      });
      invalidateTeamMembershipCache();
      res.json({ ok: true, team: updated });
    } catch (err: any) {
      const r = safeRouteError(err, { fallbackCode: 'HR_TEAM_UPDATE_FAILED' });
      res.status(r.status).json({ ok: false, error: r.code, message: r.message });
    }
  });

  const checkDissolveDepartmentScope = async (actor: ReturnType<typeof extractActorFromRequest>, teamId: string): Promise<{ status: number; body: Record<string, unknown> } | null> => {
    if (!actor || isGlobalTeamAdmin(actor)) return null;
    const allowedDepts = await managedDepartmentIdsOf(actor, prisma);
    if (allowedDepts.size === 0) {
      return { status: 403, body: { ok: false, error: 'FORBIDDEN', message: '无权解散非本人所属部门的小组。' } };
    }
    if (typeof (prisma as any).team?.findFirst !== 'function') return null;
    const existing = await prisma.team.findFirst({
      where: { id: teamId, ...(actor.companyId ? { department: { companyId: actor.companyId } } : {}) },
      select: { id: true, departmentId: true },
    });
    if (!existing) return null;
    if (!existing.departmentId || !allowedDepts.has(existing.departmentId)) {
      return { status: 403, body: { ok: false, error: 'FORBIDDEN', message: '无权解散非本人所属部门的小组。' } };
    }
    return null;
  };

  const authorizeDissolveInTx = (actor: ReturnType<typeof extractActorFromRequest>) =>
    !actor || isGlobalTeamAdmin(actor)
      ? undefined
      : async (tx: any, teamId: string) => {
          const allowedDepts = await managedDepartmentIdsOf(actor, tx);
          if (allowedDepts.size === 0) {
            return { ok: false as const, code: 'FORBIDDEN', message: '无权解散非本人所属部门的小组。' };
          }
          if (typeof tx.team?.findFirst === 'function') {
            const existing = await tx.team.findFirst({
              where: { id: teamId, ...(actor.companyId ? { department: { companyId: actor.companyId } } : {}) },
              select: { id: true, departmentId: true },
            });
            if (existing && (!existing.departmentId || !allowedDepts.has(existing.departmentId))) {
              return { ok: false as const, code: 'FORBIDDEN', message: '无权解散非本人所属部门的小组。' };
            }
          }
          return { ok: true as const, allowedDepartmentIds: [...allowedDepts] };
        };

  // v2.1 P0（DR-042 §0/T-31）：删除组 = 解散组——统一走 dissolveTeam 事务
  // （批量 revoke 全部授权 → 软删组 → 审计），消除「HR 界面删组留僵尸授权行」的分叉。
  router.delete('/teams/:id', asyncHandler(async (req: Request, res: Response) => {
    const actor = extractActorFromRequest(req);
    const extracted = extractDissolveExpectedUpdatedAt(req);
    if (!extracted.ok) {
      if (!actor) return res.status(401).json({ ok: false, error: 'UNAUTHORIZED', message: '解散小组需登录' });
      return rejectInvalidInput(res, extracted, 'INVALID_INPUT');
    }
    const scopeBlock = await checkDissolveDepartmentScope(actor, req.params.id);
    if (scopeBlock) return res.status(scopeBlock.status).json(scopeBlock.body);
    const result = await teamShareSvc.dissolveTeam(actor, req.params.id, req.ip, extracted.value, authorizeDissolveInTx(actor));
    if (!result.ok) {
      // G6.5（Task 4b）：此处原有内联 statusMap 副本，已删 —— 档位只出自 hrService 的那一条规则。
      // 本端点拿到的是 dissolveTeam 的**裸码**（跨模块返回值，不是 HrError 实例）⇒ 走 hrStatusForBareCode：
      // 认得出的码 401/403/404/409/500 逐一同值（src/teams/teamShareService.ts:412-441 全路径枚举），
      // 认不出的码答 500 —— 与收口前的 `statusMap[code] || 500` 同值（复审 F2：那是恢复，不是改行为）。
      return res.status(hrStatusForBareCode(result.error!.code)).json({ ok: false, error: result.error!.code, message: result.error!.message });
    }
    return res.json({ ok: true, deleted: true, ...result.data });
  }));

  // ════════════════════════════════════════════
  // DR-042 小组数据共享（设计真源：docs/design/03-业务规则/小组与业务数据共享.md §7）
  // 说明：本路由 W-C 起挂 scope 门（GET hr:read / 写 hr:write + /teams/mine 全登录放开），
  // 建组/解散/审计视图为 hr:write（ADMIN 总领导）口径；组长/主管的就地共享走
  // /api/v2/relations/:id/team-shares（双重门禁在 teamShareService）。
  // ════════════════════════════════════════════

  // 解散组（事务化：批量 revoke 授权 → 软删组 → 审计；重复解散 409，T-04/T-05）
  router.post('/teams/:id/dissolve', asyncHandler(async (req: Request, res: Response) => {
    const actor = extractActorFromRequest(req);
    const extracted = extractDissolveExpectedUpdatedAt(req);
    if (!extracted.ok) {
      if (!actor) return res.status(401).json({ ok: false, error: 'UNAUTHORIZED', message: '解散小组需登录' });
      return rejectInvalidInput(res, extracted, 'INVALID_INPUT');
    }
    const scopeBlock = await checkDissolveDepartmentScope(actor, req.params.id);
    if (scopeBlock) return res.status(scopeBlock.status).json(scopeBlock.body);
    const result = await teamShareSvc.dissolveTeam(actor, req.params.id, req.ip, extracted.value, authorizeDissolveInTx(actor));
    if (!result.ok) {
      // G6.5（Task 4b）：此处原有内联 statusMap 副本，已删 —— 档位只出自 hrService 的那一条规则。
      // 本端点拿到的是 dissolveTeam 的**裸码**（跨模块返回值，不是 HrError 实例）⇒ 走 hrStatusForBareCode：
      // 认得出的码 401/403/404/409/500 逐一同值（src/teams/teamShareService.ts:412-441 全路径枚举），
      // 认不出的码答 500 —— 与收口前的 `statusMap[code] || 500` 同值（复审 F2：那是恢复，不是改行为）。
      return res.status(hrStatusForBareCode(result.error!.code)).json({ ok: false, error: result.error!.code, message: result.error!.message });
    }
    return res.json({ ok: true, ...result.data });
  }));

  // 组内授权列表（含已撤销，审计视图，分页）
  router.get('/teams/:id/grants', async (req: Request, res: Response) => {
    try {
      const actor = extractActorFromRequest(req);
      const ctxCompanyId = currentCompanyId();
      const companyId = ctxCompanyId !== undefined ? ctxCompanyId : actor?.companyId;
      if ((requireAuth && !companyId) || companyId === null || (typeof companyId === 'string' && !companyId.trim())) {
        return res.status(403).json({ ok: false, error: 'TENANT_ROUTE_UNAVAILABLE', message: '当前会话未绑定公司，无法访问小组授权数据。' });
      }
      if (requireAuth && !(hasScope(actor, 'hr:write') || hasScope(actor, 'relations:write'))) {
        return res.status(403).json({ ok: false, error: 'INSUFFICIENT_SCOPE', message: '查看小组客户授权需要人事管理或客户管理权限。' });
      }
      const activeOnlyParam = asOptionalQueryString(req.query.activeOnly, 'activeOnly', 16);
      if (!activeOnlyParam.ok) {
        return rejectInvalidInput(res, activeOnlyParam);
      }
      if (activeOnlyParam.value !== undefined && activeOnlyParam.value !== 'true' && activeOnlyParam.value !== 'false') {
        return res.status(400).json({ ok: false, error: 'VALIDATION_FAILED', message: 'activeOnly 参数仅支持 true 或 false。' });
      }
      const limitParam = parseOptionalPositiveIntQuery(req.query.limit, 'limit');
      if (!limitParam.ok) {
        return rejectInvalidInput(res, limitParam);
      }
      const team = await prisma.team.findFirst({
        where: { id: req.params.id },
        select: { id: true, departmentId: true, leaderId: true },
      });
      if (!team) {
        return res.status(404).json({ ok: false, error: 'TEAM_NOT_FOUND', message: '小组不存在。' });
      }
      if (requireAuth && actor && !isGlobalTeamAdmin(actor)) {
        const isLeader = Boolean(team.leaderId && team.leaderId === actor.userId);
        const isManagedDept = hasScope(actor, 'hr:write')
          && Boolean(team.departmentId)
          && (await managedDepartmentIdsOf(actor, prisma)).has(team.departmentId!);
        let isActiveMember = false;
        if (!isLeader && !isManagedDept && typeof (prisma as any).teamMember?.findFirst === 'function') {
          isActiveMember = Boolean(await prisma.teamMember.findFirst({
            where: { teamId: team.id, userId: actor.userId, leftAt: null },
            select: { id: true },
          }));
        }
        if (!isLeader && !isManagedDept && !isActiveMember) {
          return res.status(403).json({ ok: false, error: 'FORBIDDEN', message: '无权查看非本人所在或管辖部门小组的客户授权。' });
        }
      }
      const activeOnly = activeOnlyParam.value === 'true';
      const grants = await teamShareSvc.listTeamGrants(req.params.id, activeOnly, {
        companyId: companyId || undefined,
        limit: limitParam.value,
      });
      res.json({ ok: true, grants });
    } catch (err: any) {
      const r = safeRouteError(err, { fallbackCode: 'HR_TEAM_GRANTS_FETCH_FAILED' });
      res.status(r.status).json({ ok: false, error: r.code, message: r.message });
    }
  });

  // 组经营概况聚合（v2.1 §8.6 视角聚焦器的数据源）：组生效授权的 relation 集
  // → 关联客户 + 派生订单 + 金额/状态统计。纯展示层聚合，不动任何权限接口。
  router.get('/teams/:id/overview', async (req: Request, res: Response) => {
    try {
      const actor = extractActorFromRequest(req);
      if (requireAuth && !(hasScope(actor, 'relations:read') || hasScope(actor, 'orders:read') || hasScope(actor, 'crm:read'))) {
        return res.status(403).json({ ok: false, error: 'FORBIDDEN', message: '查看小组经营概况需具备客户或订单读取权限。' });
      }
      const ctxCompanyId = currentCompanyId();
      const companyId = ctxCompanyId !== undefined ? ctxCompanyId : actor?.companyId;
      if ((requireAuth && !companyId) || companyId === null || (typeof companyId === 'string' && !companyId.trim())) {
        return res.status(403).json({ ok: false, error: 'TENANT_ROUTE_UNAVAILABLE', message: '当前会话未绑定公司，无法访问小组经营概况。' });
      }
      const teamId = req.params.id;
      const team = await prisma.team.findFirst({
        where: { id: teamId, status: 'active', deletedAt: null },
        select: { id: true, name: true, description: true, leaderId: true, departmentId: true },
      });
      if (!team) return res.status(404).json({ ok: false, error: 'TEAM_NOT_FOUND', message: '小组不存在、已停用或已解散' });
      if (requireAuth && actor && !isGlobalTeamAdmin(actor)) {
        const isLeader = Boolean(team.leaderId && team.leaderId === actor.userId);
        const isManagedDept = hasScope(actor, 'hr:write')
          && Boolean(team.departmentId)
          && (await managedDepartmentIdsOf(actor, prisma)).has(team.departmentId!);
        let isActiveMember = false;
        if (!isLeader && !isManagedDept && typeof (prisma as any).teamMember?.findFirst === 'function') {
          isActiveMember = Boolean(await prisma.teamMember.findFirst({
            where: { teamId: team.id, userId: actor.userId, leftAt: null },
            select: { id: true },
          }));
        }
        if (!isLeader && !isManagedDept && !isActiveMember) {
          return res.status(403).json({ ok: false, error: 'FORBIDDEN', message: '无权查看非本人所在或管辖部门小组的经营概况。' });
        }
      }

      const grants = await teamShareSvc.listTeamGrants(teamId, true, {
        companyId: companyId || undefined,
        limit: 500,
      }); // 仅生效授权
      const relationIds = grants.filter(g => g.entityType === 'relation').map(g => g.entityId);
      if (companyId && relationIds.length > 0) {
        return res.status(403).json({ ok: false, error: 'TENANT_ROUTE_UNAVAILABLE', message: '此旧接口尚未支持公司隔离，请使用公司业务页面。' });
      }
      const relations = relationIds.length > 0
        ? await prisma.relation.findMany({
            where: { id: { in: relationIds }, deletedAt: null },
            select: { id: true, name: true, stage: true, tier: true, ownerId: true },
            orderBy: { id: 'asc' },
            take: 500,
          })
        : [];
      const orders = relationIds.length > 0
        ? await prisma.order.findMany({
            where: { customerRelationId: { in: relationIds }, deletedAt: null },
            select: { id: true, poNumber: true, status: true, quoteAmount: true, currency: true, customerRelationId: true },
            orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
            take: 50,
          })
        : [];

      const byStatus: Record<string, { count: number; amount: number | null; amountByCurrency: Record<string, number> }> = {};
      const amountByCurrency: Record<string, number> = {};
      for (const o of orders) {
        const amt = orderAmountOf(o);
        const cur = (typeof o.currency === 'string' && o.currency.trim() ? o.currency.trim().toUpperCase() : 'UNKNOWN');
        amountByCurrency[cur] = (amountByCurrency[cur] || 0) + amt;
        const bucket = byStatus[o.status] || { count: 0, amount: 0, amountByCurrency: {} };
        bucket.count += 1;
        bucket.amountByCurrency[cur] = (bucket.amountByCurrency[cur] || 0) + amt;
        const bucketCurrencies = Object.keys(bucket.amountByCurrency);
        bucket.amount = bucketCurrencies.length <= 1 ? (bucketCurrencies.length === 1 ? bucket.amountByCurrency[bucketCurrencies[0]] : 0) : null;
        byStatus[o.status] = bucket;
      }
      const currencies = Object.keys(amountByCurrency);
      const mixedCurrency = currencies.length > 1;
      const totalAmount = mixedCurrency ? null : (currencies.length === 1 ? amountByCurrency[currencies[0]] : 0);
      res.json({
        ok: true,
        overview: {
          team,
          activeGrants: grants.length,
          relations,
          orders,
          orderStats: { total: orders.length, totalAmount, amountByCurrency, mixedCurrency, byStatus },
        },
      });
    } catch (err: any) {
      const r = safeRouteError(err, { fallbackCode: 'HR_TEAM_OVERVIEW_FAILED' });
      res.status(r.status).json({ ok: false, error: r.code, message: r.message });
    }
  });

  // 当前用户所在组（会话态；前端「我的小组」入口 + 徽章数据源）
  router.get('/teams/mine', async (req: Request, res: Response) => {
    try {
      const actor = extractActorFromRequest(req);
      if (!actor?.userId) return res.status(401).json({ ok: false, error: 'UNAUTHORIZED', message: '需登录' });
      // 公司会话只返回本公司部门下的小组；成员只列在职（公司成员在职且账号启用）者，供左上角头像串使用（规格 §5）。
      const companyId = actor.companyId || null;
      const MINE_TEAMS_CAP = 500;
      const memberships = await prisma.teamMember.findMany({
        where: { userId: actor.userId, leftAt: null, team: { deletedAt: null, status: 'active', ...(companyId ? { department: { companyId } } : {}) } },
        include: { team: true },
        orderBy: { id: 'asc' },
        take: MINE_TEAMS_CAP + 1,
      });
      if (memberships.length > MINE_TEAMS_CAP) {
        return res.status(503).json({ ok: false, error: 'HR_TEAM_MEMBER_CAP_EXCEEDED', message: '所在小组数量超出单次查询安全上限，请联系管理员核对。' });
      }
      const rows = memberships.map((m: any) => m.team).filter(Boolean);
      const MINE_ROSTER_CAP = 2000;
      const MINE_CHUNK_SIZE = 200;
      const teamIds = [...new Set(rows.map((t: any) => t.id).filter(Boolean))];
      const roster: Array<{ teamId: string; userId: string; joinedAt: any }> = [];
      for (let i = 0; i < teamIds.length; i += MINE_CHUNK_SIZE) {
        const chunk = teamIds.slice(i, i + MINE_CHUNK_SIZE);
        const remaining = MINE_ROSTER_CAP - roster.length + 1;
        const part = await prisma.teamMember.findMany({
          where: { teamId: { in: chunk }, leftAt: null },
          select: { teamId: true, userId: true, joinedAt: true },
          orderBy: [{ joinedAt: 'asc' }, { id: 'asc' }],
          take: remaining,
        });
        roster.push(...part);
        if (roster.length > MINE_ROSTER_CAP) {
          return res.status(503).json({ ok: false, error: 'HR_TEAM_MEMBER_CAP_EXCEEDED', message: '所在小组成员数量超出单次查询安全上限，请联系管理员核对。' });
        }
      }
      // companyHrClient filters userAccount to active memberships in the current company.
      const userIds = [...new Set(roster.map((m: any) => m.userId as string))];
      const people = new Map<string, { id: string; name: string; avatarUrl?: string }>();
      for (let i = 0; i < userIds.length; i += MINE_CHUNK_SIZE) {
        const chunk = userIds.slice(i, i + MINE_CHUNK_SIZE);
        for (const u of await prisma.userAccount.findMany({ where: { id: { in: chunk }, status: 'active', deletedAt: null }, select: { id: true, displayName: true, avatarUrl: true }, orderBy: { id: 'asc' }, take: chunk.length })) {
          people.set(u.id, { id: u.id, name: u.displayName || u.id, ...(u.avatarUrl ? { avatarUrl: u.avatarUrl } : {}) });
        }
      }
      const teams = rows.map((t: any) => ({ id: t.id, name: t.name, description: t.description, leaderId: t.leaderId, status: t.status,
        members: roster.filter((m: any) => m.teamId === t.id && people.has(m.userId)).map((m: any) => people.get(m.userId)!) }));
      res.json({ ok: true, teams });
    } catch (err: any) {
      const r = safeRouteError(err, { fallbackCode: 'HR_MY_TEAMS_FETCH_FAILED' });
      res.status(r.status).json({ ok: false, error: r.code, message: r.message });
    }
  });

  // Team members
  router.get('/teams/:id/member-candidates', async (req, res) => {
    try {
      const actor = extractActorFromRequest(req);
      if (requireAuth && actor && !hasScope(actor, 'hr:write')) {
        return res.status(403).json({ ok: false, error: 'FORBIDDEN', message: '查看可添加成员需要人事管理权限。' });
      }
      if (requireAuth && actor && !isGlobalTeamAdmin(actor)) {
        const team = await prisma.team.findFirst({
          where: { id: req.params.id, deletedAt: null },
          select: { id: true, departmentId: true },
        });
        if (!team) {
          return res.status(404).json({ ok: false, error: 'TEAM_NOT_FOUND', message: '小组不存在。' });
        }
        const allowed = await managedDepartmentIdsOf(actor, prisma);
        if (allowed.size === 0 || !team.departmentId || !allowed.has(team.departmentId)) {
          return res.status(403).json({ ok: false, error: 'FORBIDDEN', message: '无权查看非本人所辖部门小组的候选成员。' });
        }
      }
      res.json({ ok: true, users: await listTeamMemberCandidates(prisma, req.params.id) });
    }
    catch (error) {
      if (error instanceof OrganizationError) return res.status(error.status).json({ ok: false, message: error.message });
      const r = safeRouteError(error, { fallbackCode: 'HR_MEMBER_CANDIDATES_FAILED' });
      res.status(r.status).json({ ok: false, error: r.code, message: r.message });
    }
  });
  router.post('/teams/:id/members', async (req, res) => {
    try {
      const userId = req.body?.userId;
      if (typeof userId !== 'string' || !userId.trim() || userId.length > 200) {
        return res.status(400).json({ ok: false, error: 'INVALID_MEMBERSHIP', message: '请选择已有用户。' });
      }
      const actor = extractActorFromRequest(req);
      if (actor && !isGlobalTeamAdmin(actor)) {
        if (userId.trim() === actor.userId) {
          return res.status(403).json({ ok: false, error: 'FORBIDDEN', message: '不能将本人加入小组，请由管理员或总经理操作。' });
        }
        const allowedDepts = await managedDepartmentIdsOf(actor, prisma);
        if (allowedDepts.size === 0) {
          return res.status(403).json({ ok: false, error: 'FORBIDDEN', message: '无权向非本人所属部门的小组添加成员。' });
        }
        const targetTeam = await prisma.team.findFirst({ where: { id: req.params.id }, select: { id: true, departmentId: true } });
        if (targetTeam && (!targetTeam.departmentId || !allowedDepts.has(targetTeam.departmentId))) {
          return res.status(403).json({ ok: false, error: 'FORBIDDEN', message: '无权向非本人所属部门的小组添加成员。' });
        }
      }
      const authorizeTeam = actor && !isGlobalTeamAdmin(actor)
        ? async (tx: Prisma.TransactionClient, team: { id: string; departmentId: string | null }) => {
            const liveAllowed = await managedDepartmentIdsOf(actor, tx);
            if (liveAllowed.size === 0 || !team.departmentId || !liveAllowed.has(team.departmentId)) {
              throw new OrganizationError('无权向非本人所属部门的小组添加成员。', 403, 'FORBIDDEN');
            }
          }
        : undefined;
      const member = await addExistingTeamMember(prisma, req.params.id, userId, async (tx, member) => {
        await writeRouteAuditLog({ prisma: tx as any, actorId: actorIdFromRequest(req), companyId: extractActorFromRequest(req)?.companyId, source: 'route:hr:add_team_member', operation: 'add_team_member', targetType: 'TeamMember', targetId: member.id, after: { teamId: member.teamId, userId: member.userId }, ip: req.ip || null });
      }, authorizeTeam);
      invalidateTeamMembershipCache();
      res.json({ ok: true, member });
    } catch (error) {
      if (error instanceof OrganizationError) return res.status(error.status).json({ ok: false, error: error.code || 'INVALID_MEMBERSHIP', message: error.message });
      const r = safeRouteError(error, { fallbackCode: 'HR_TEAM_MEMBER_ADD_FAILED' });
      res.status(r.status).json({ ok: false, error: r.code, message: r.message });
    }
  });

  router.delete('/teams/:id/members/:userId', async (req: Request, res: Response) => {
    try {
      const { id, userId } = req.params;
      const existing = await prisma.team.findFirst({ where: { id }, select: { id: true, status: true, deletedAt: true, departmentId: true } });
      if (!existing) {
        return res.status(404).json({ ok: false, error: 'TEAM_NOT_FOUND', message: '小组不存在。' });
      }
      const actor = extractActorFromRequest(req);
      if (actor && !isGlobalTeamAdmin(actor)) {
        const allowedDepts = await managedDepartmentIdsOf(actor, prisma);
        if (allowedDepts.size === 0 || !existing.departmentId || !allowedDepts.has(existing.departmentId)) {
          return res.status(403).json({ ok: false, error: 'FORBIDDEN', message: '无权从非本人所属部门的小组移除成员。' });
        }
      }
      if ((existing.deletedAt !== null && existing.deletedAt !== undefined) || existing.status === 'dissolved') {
        return res.status(409).json({ ok: false, error: 'TEAM_DISSOLVED', message: '小组已解散，无法移除成员。' });
      }
      const removeCompanyId = actor?.companyId;
      const removed = await prisma.$transaction(async (tx) => {
        if (removeCompanyId) {
          const isPlatformActor = Boolean(currentPlatformCompanyContext()?.companyId === removeCompanyId);
          let lockedCompanyStatus: string | undefined;
          if (typeof (tx as any).$queryRaw === 'function') {
            const companyRows = await (tx as any).$queryRaw`SELECT "id", "status" FROM "Company" WHERE "id" = ${removeCompanyId}::uuid FOR NO KEY UPDATE`;
            if (Array.isArray(companyRows) && companyRows.length > 0 && typeof companyRows[0]?.status === 'string') {
              lockedCompanyStatus = companyRows[0].status;
            }
          }
          if (!isPlatformActor) {
            if (lockedCompanyStatus !== undefined) {
              if (lockedCompanyStatus !== 'active') {
                throw Object.assign(new Error('公司已停用或不存在，无法调整小组成员。'), { code: 'COMPANY_INACTIVE', status: 409, statusCode: 409 });
              }
            } else if (typeof (tx as any).company?.findUnique === 'function') {
              const companyRow = await (tx as any).company.findUnique({ where: { id: removeCompanyId }, select: { status: true } });
              if (!companyRow || (companyRow.status !== undefined && companyRow.status !== 'active')) {
                throw Object.assign(new Error('公司已停用或不存在，无法调整小组成员。'), { code: 'COMPANY_INACTIVE', status: 409, statusCode: 409 });
              }
            }
          }
        }
        if (typeof (tx as any).$queryRaw === 'function') {
          if (removeCompanyId) {
            await (tx as any).$queryRaw`SELECT id FROM "Team" WHERE id = ${id} AND "departmentId" IN (SELECT "id" FROM "Department" WHERE "companyId" = ${removeCompanyId}::uuid) FOR NO KEY UPDATE`;
          } else {
            await (tx as any).$queryRaw`SELECT id FROM "Team" WHERE id = ${id} FOR NO KEY UPDATE`;
          }
        }
        let allowedDeptIds: string[] | undefined;
        if (actor && !isGlobalTeamAdmin(actor)) {
          const liveAllowed = await managedDepartmentIdsOf(actor, tx);
          if (liveAllowed.size === 0) {
            throw new HrError('FORBIDDEN', '无权从非本人所属部门的小组移除成员。');
          }
          if (typeof (tx as any).team?.findFirst === 'function') {
            const liveTeam = await (tx as any).team.findFirst({ where: { id }, select: { id: true, status: true, deletedAt: true, departmentId: true } });
            if (liveTeam && (!liveTeam.departmentId || !liveAllowed.has(liveTeam.departmentId))) {
              throw new HrError('FORBIDDEN', '无权从非本人所属部门的小组移除成员。');
            }
          }
          allowedDeptIds = [...liveAllowed];
        }
        const result = await tx.teamMember.updateMany({
          where: { teamId: id, userId, leftAt: null, team: { deletedAt: null, status: { not: 'dissolved' }, ...(allowedDeptIds ? { departmentId: { in: allowedDeptIds } } : {}) } },
          data: { leftAt: new Date() },
        });
        const cleared = await tx.team.updateMany({
          where: { id, leaderId: userId, deletedAt: null, status: { not: 'dissolved' }, ...(allowedDeptIds ? { departmentId: { in: allowedDeptIds } } : {}) },
          data: { leaderId: null },
        });
        if (result.count === 0 && cleared.count === 0) return false;
        await writeRouteAuditLog({
          prisma: tx as any,
          actorId: actorIdFromRequest(req),
          companyId: extractActorFromRequest(req)?.companyId,
          source: 'route:hr:remove_team_member',
          operation: 'remove_team_member',
          targetType: 'TeamMember',
          targetId: `${id}:${userId}`,
          after: { teamId: id, userId, removed: result.count > 0, ...(cleared.count > 0 ? { leaderCleared: true } : {}) },
          ip: req.ip || null,
        });
        return true;
      });
      if (removed) invalidateTeamMembershipCache();
      res.json({ ok: true, removed });
    } catch (err: any) {
      const r = safeRouteError(err, { fallbackCode: 'HR_TEAM_MEMBER_REMOVE_FAILED' });
      res.status(r.status).json({ ok: false, error: r.code, message: r.message });
    }
  });

  // ════════════════════════════════════════════
  // C3 HR 深化 — 员工档案 / 生命周期 / 考勤请假 / 薪资 / 绩效 / 培训
  // 业务规则统一收口 hrService，route 只做参数透传 + 审计
  // ════════════════════════════════════════════
  const hr = createHrService(prisma);
  const employment = (req: Request) => {
    const actor = extractActorFromRequest(req);
    return actor?.companyId ? createCompanyEmploymentService(options.prisma, actor.companyId, actor.userId, { canAssignJobs: hasScope(actor, 'users:admin'), actorIsPlatformCompany: actor.platformCompany?.companyId === actor.companyId }) : hr;
  };

  /**
   * 带审计的写操作包装。错误出口走 `shared/routeError`（G6.5 · §9 B22）：
   * 业务错误（`HrError`，其 `statusCode` 的默认值出自 `hrService.hrStatusForCode` 这一份真源）
   * 原样透传自己的码与文案；未预期异常答注册表文案，**不再把 `err.message` 原文发给前端**。
   */
  async function audited(
    req: Request,
    res: Response,
    ctx: { source: string; operation: string; targetType: string; targetId: () => string; changedFields?: () => string[] },
    fn: () => Promise<{ payload: Record<string, unknown>; auditAfter?: Record<string, unknown> }>,
  ) {
    try {
      const { payload, auditAfter } = await fn();
      const companyEmployment = extractActorFromRequest(req)?.companyId && ['EmployeeProfile', 'EmploymentEvent'].includes(ctx.targetType);
      const targetId = ctx.targetId();
      const after = isSalaryAuditTargetType(ctx.targetType)
        ? summarizeSalaryAuditAfter(
            { operation: ctx.operation, targetType: ctx.targetType, targetId },
            auditAfter ?? payload,
            ctx.changedFields?.(),
          )
        : (auditAfter ?? payload);
      if (!companyEmployment) await writeRouteAuditLog({
        prisma,
        actorId: actorIdFromRequest(req),
        companyId: extractActorFromRequest(req)?.companyId,
        source: ctx.source,
        operation: ctx.operation,
        targetType: ctx.targetType,
        targetId,
        after,
        ip: req.ip || null,
      });
      res.json({ ok: true, ...payload });
    } catch (err: any) {
      const r = safeRouteError(err, { fallbackCode: 'HR_OPERATION_FAILED' });
      res.status(r.status).json({ ok: false, error: r.code, message: r.message });
    }
  }

  const SENSITIVE_EVENT_TYPES = new Set(['Suspend', 'Terminate', 'Resign']);
  const redactProfileIfReadOnly = <T extends Record<string, any>>(req: Request, profile: T): T => {
    if (!requireAuth || hasScope(extractActorFromRequest(req), 'hr:write')) return profile;
    return { ...profile, phone: null, emergencyContact: null, notes: null };
  };

  // ── C3a 员工档案 ──
  router.get('/employees', async (req: Request, res: Response) => {
    try {
      const parsed = parseOptionalQueryStrings(req.query as Record<string, unknown>, ['status', 'deptId', 'q']);
      if (!parsed.ok) {
        return rejectInvalidInput(res, parsed);
      }
      const rawEmployees = await employment(req).listProfiles(parsed.values);
      const employees = Array.isArray(rawEmployees) ? rawEmployees.map(item => redactProfileIfReadOnly(req, item)) : rawEmployees;
      res.json({ ok: true, employees });
    } catch (err: any) {
      const r = safeRouteError(err, { fallbackCode: 'HR_EMPLOYEES_FETCH_FAILED' });
      res.status(r.status).json({ ok: false, error: r.code, message: r.message });
    }
  });

  router.get('/employees/:userId', async (req: Request, res: Response) => {
    try {
      const profile = await employment(req).getProfile(req.params.userId);
      if (!profile) return res.status(404).json({ ok: false, error: 'PROFILE_NOT_FOUND', message: '员工档案不存在' });
      res.json({ ok: true, profile: redactProfileIfReadOnly(req, profile) });
    } catch (err: any) {
      const r = safeRouteError(err, { fallbackCode: 'HR_EMPLOYEE_FETCH_FAILED' });
      res.status(r.status).json({ ok: false, error: r.code, message: r.message });
    }
  });

  router.put('/employees/:userId', async (req: Request, res: Response) => {
    await audited(req, res, {
      source: 'route:hr:upsert_employee', operation: 'upsert_employee',
      targetType: 'EmployeeProfile', targetId: () => req.params.userId,
    }, async () => {
      const { profile, created } = await employment(req).upsertProfile({ ...req.body, userId: req.params.userId });
      return { payload: { profile, created } };
    });
  });

  router.delete('/employees/:userId', async (req: Request, res: Response) => {
    await audited(req, res, {
      source: 'route:hr:delete_employee', operation: 'delete_employee',
      targetType: 'EmployeeProfile', targetId: () => req.params.userId,
    }, async () => ({ payload: await employment(req).deleteProfile(req.params.userId) }));
  });

  // ── C3a 生命周期事件 ──
  router.get('/employment-events', async (req: Request, res: Response) => {
    try {
      const parsed = parseOptionalQueryStrings(req.query as Record<string, unknown>, ['userId', 'type']);
      if (!parsed.ok) {
        return rejectInvalidInput(res, parsed);
      }
      const parsedLimit = parseOptionalPositiveIntQuery(req.query.limit, 'limit');
      if (!parsedLimit.ok) {
        return rejectInvalidInput(res, parsedLimit);
      }
      const rawEvents = await employment(req).listEmploymentEvents({ ...parsed.values, limit: parsedLimit.value });
      const canSeeEventReason = !requireAuth || hasScope(extractActorFromRequest(req), 'hr:write');
      const events = !canSeeEventReason && Array.isArray(rawEvents)
        ? rawEvents.map((ev: any) => (SENSITIVE_EVENT_TYPES.has(ev?.type) ? { ...ev, reason: null } : ev))
        : rawEvents;
      res.json({ ok: true, events });
    } catch (err: any) {
      const r = safeRouteError(err, { fallbackCode: 'HR_EVENTS_FETCH_FAILED' });
      res.status(r.status).json({ ok: false, error: r.code, message: r.message });
    }
  });

  router.post('/employment-events', async (req: Request, res: Response) => {
    await audited(req, res, {
      source: 'route:hr:record_employment_event', operation: 'record_employment_event',
      targetType: 'EmploymentEvent', targetId: () => req.body?.userId || 'unknown',
    }, async () => {
      const { event, accountDisabled, leftTeams, jobChanged } = await employment(req).recordEmploymentEvent(actorIdFromRequest(req) ?? 'unknown', req.body || {}) as { event: unknown; accountDisabled?: boolean; leftTeams?: number; jobChanged?: boolean };
      if (leftTeams || jobChanged) invalidateTeamMembershipCache();
      return { payload: { event, accountDisabled, leftTeams, jobChanged } };
    });
  });

  // ── C3b 考勤 ──
  router.get('/attendance', async (req: Request, res: Response) => {
    try {
      const parsed = parseOptionalQueryStrings(req.query as Record<string, unknown>, ['userId', 'month', 'date', 'status']);
      if (!parsed.ok) {
        return rejectInvalidInput(res, parsed);
      }
      const records = await hr.listAttendance(parsed.values);
      res.json({ ok: true, records });
    } catch (err: any) {
      const r = safeRouteError(err, { fallbackCode: 'HR_ATTENDANCE_FETCH_FAILED' });
      res.status(r.status).json({ ok: false, error: r.code, message: r.message });
    }
  });

  router.get('/attendance/summary', async (req: Request, res: Response) => {
    try {
      const monthParam = asOptionalQueryString(req.query.month, 'month');
      if (!monthParam.ok) {
        return rejectInvalidInput(res, monthParam);
      }
      const summary = await hr.attendanceSummary(monthParam.value ?? '');
      res.json({ ok: true, summary });
    } catch (err: any) {
      const r = safeRouteError(err, { fallbackCode: 'HR_ATTENDANCE_SUMMARY_FAILED' });
      res.status(r.status).json({ ok: false, error: r.code, message: r.message });
    }
  });

  router.post('/attendance', async (req: Request, res: Response) => {
    await audited(req, res, {
      source: 'route:hr:upsert_attendance', operation: 'upsert_attendance',
      targetType: 'AttendanceRecord', targetId: () => `${req.body?.userId || 'unknown'}:${req.body?.date || ''}`,
    }, async () => {
      // 卫生项（2026-09-03）：写入前校验 userId 外键存在（AttendanceRecord 唯一外键列），
      // 防脏数据孤儿考勤记录（前端可保存后查询 → 姓名恒空）。不存在 → 400 中文错误，不落库。
      const attendanceUserId = (req.body || {}).userId;
      if (typeof attendanceUserId !== 'string' || !attendanceUserId.trim()) {
        throw new HrError('VALIDATION_FAILED', 'userId 必填');
      }
      const attendanceUser = await prisma.userAccount.findUnique({
        where: { id: attendanceUserId.trim() },
        select: { id: true },
      });
      if (!attendanceUser) {
        throw new HrError('VALIDATION_FAILED', 'userId 不存在，请核对后重试。');
      }
      const { record } = await hr.upsertAttendance(req.body || {});
      return { payload: { record } };
    });
  });

  // ── C3b 请假 ──
  router.get('/leave-requests', async (req: Request, res: Response) => {
    try {
      const parsed = parseOptionalQueryStrings(req.query as Record<string, unknown>, ['userId', 'status']);
      if (!parsed.ok) {
        return rejectInvalidInput(res, parsed);
      }
      const requests = await hr.listLeaveRequests(parsed.values);
      res.json({ ok: true, requests });
    } catch (err: any) {
      const r = safeRouteError(err, { fallbackCode: 'HR_LEAVE_FETCH_FAILED' });
      res.status(r.status).json({ ok: false, error: r.code, message: r.message });
    }
  });

  router.post('/leave-requests', async (req: Request, res: Response) => {
    await audited(req, res, {
      source: 'route:hr:create_leave_request', operation: 'create_leave_request',
      targetType: 'LeaveRequest', targetId: () => req.body?.userId || 'unknown',
    }, async () => {
      const { request } = await hr.createLeaveRequest(req.body || {});
      return { payload: { request } };
    });
  });

  router.post('/leave-requests/:id/decide', async (req: Request, res: Response) => {
    await audited(req, res, {
      source: 'route:hr:decide_leave_request', operation: 'decide_leave_request',
      targetType: 'LeaveRequest', targetId: () => req.params.id,
    }, async () => {
      const { decision, rejectReason } = req.body || {};
      if (decision !== 'Approved' && decision !== 'Rejected') {
        throw new HrError('VALIDATION_FAILED', 'decision 须为 Approved 或 Rejected');
      }
      const { request } = await hr.decideLeaveRequest(actorIdFromRequest(req) ?? 'unknown', req.params.id, decision, rejectReason);
      return { payload: { request } };
    });
  });

  router.post('/leave-requests/:id/cancel', async (req: Request, res: Response) => {
    await audited(req, res, {
      source: 'route:hr:cancel_leave_request', operation: 'cancel_leave_request',
      targetType: 'LeaveRequest', targetId: () => req.params.id,
    }, async () => {
      const { request } = await hr.cancelLeaveRequest(req.params.id);
      return { payload: { request } };
    });
  });

  // ── C3c 薪资 ──
  router.get('/salary-structures/:userId', async (req: Request, res: Response) => {
    try {
      const structures = await hr.getSalaryHistory(req.params.userId);
      res.json({ ok: true, structures });
    } catch (err: any) {
      const r = safeRouteError(err, { fallbackCode: 'HR_SALARY_FETCH_FAILED' });
      res.status(r.status).json({ ok: false, error: r.code, message: r.message });
    }
  });

  router.post('/salary-structures', async (req: Request, res: Response) => {
    await audited(req, res, {
      source: 'route:hr:set_salary_structure', operation: 'set_salary_structure',
      targetType: 'SalaryStructure', targetId: () => req.body?.userId || 'unknown',
      changedFields: () => pickChangedFields(req.body, SALARY_STRUCTURE_ALLOWED_FIELDS),
    }, async () => {
      const result = await hr.setSalaryStructure(req.body || {});
      return { payload: result };
    });
  });

  router.get('/payroll-runs', async (_req: Request, res: Response) => {
    try {
      const runs = await hr.listPayrollRuns();
      res.json({ ok: true, runs });
    } catch (err: any) {
      const r = safeRouteError(err, { fallbackCode: 'HR_PAYROLL_FETCH_FAILED' });
      res.status(r.status).json({ ok: false, error: r.code, message: r.message });
    }
  });

  router.get('/payroll-runs/:id', async (req: Request, res: Response) => {
    try {
      const run = await hr.getPayrollRun(req.params.id);
      if (!run) return res.status(404).json({ ok: false, error: 'RUN_NOT_FOUND', message: '工资单不存在' });
      res.json({ ok: true, run });
    } catch (err: any) {
      const r = safeRouteError(err, { fallbackCode: 'HR_PAYROLL_FETCH_FAILED' });
      res.status(r.status).json({ ok: false, error: r.code, message: r.message });
    }
  });

  router.post('/payroll-runs', async (req: Request, res: Response) => {
    await audited(req, res, {
      source: 'route:hr:create_payroll_run', operation: 'create_payroll_run',
      targetType: 'PayrollRun', targetId: () => req.body?.period || 'unknown',
      changedFields: () => pickChangedFields(req.body, PAYROLL_RUN_ALLOWED_FIELDS),
    }, async () => {
      const { run } = await hr.createPayrollRun(req.body?.period, req.body?.note);
      return { payload: { run } };
    });
  });

  router.post('/payroll-runs/:id/generate', async (req: Request, res: Response) => {
    await audited(req, res, {
      source: 'route:hr:generate_payroll_items', operation: 'generate_payroll_items',
      targetType: 'PayrollRun', targetId: () => req.params.id,
    }, async () => ({ payload: await hr.generatePayrollItems(req.params.id) }));
  });

  router.patch('/payroll-items/:id', async (req: Request, res: Response) => {
    await audited(req, res, {
      source: 'route:hr:update_payroll_item', operation: 'update_payroll_item',
      targetType: 'PayrollItem', targetId: () => req.params.id,
      changedFields: () => pickChangedFields(req.body, PAYROLL_ITEM_ALLOWED_FIELDS),
    }, async () => {
      const { item } = await hr.updatePayrollItem(req.params.id, req.body || {});
      return { payload: { item } };
    });
  });

  router.post('/payroll-runs/:id/confirm', async (req: Request, res: Response) => {
    await audited(req, res, {
      source: 'route:hr:confirm_payroll_run', operation: 'confirm_payroll_run',
      targetType: 'PayrollRun', targetId: () => req.params.id,
    }, async () => {
      const { run } = await hr.confirmPayrollRun(req.params.id);
      return { payload: { run } };
    });
  });

  router.post('/payroll-runs/:id/pay', async (req: Request, res: Response) => {
    await audited(req, res, {
      source: 'route:hr:mark_payroll_paid', operation: 'mark_payroll_paid',
      targetType: 'PayrollRun', targetId: () => req.params.id,
    }, async () => {
      const { run } = await hr.markPayrollPaid(req.params.id);
      return { payload: { run } };
    });
  });

  // ── C3d 绩效 ──
  router.get('/performance-cycles', async (_req: Request, res: Response) => {
    try {
      const cycles = await hr.listPerformanceCycles();
      res.json({ ok: true, cycles });
    } catch (err: any) {
      const r = safeRouteError(err, { fallbackCode: 'HR_CYCLES_FETCH_FAILED' });
      res.status(r.status).json({ ok: false, error: r.code, message: r.message });
    }
  });

  router.post('/performance-cycles', async (req: Request, res: Response) => {
    await audited(req, res, {
      source: 'route:hr:create_performance_cycle', operation: 'create_performance_cycle',
      targetType: 'PerformanceCycle', targetId: () => req.body?.period || 'unknown',
    }, async () => {
      const { cycle } = await hr.createPerformanceCycle(req.body || {});
      return { payload: { cycle } };
    });
  });

  router.post('/performance-cycles/:id/close', async (req: Request, res: Response) => {
    await audited(req, res, {
      source: 'route:hr:close_performance_cycle', operation: 'close_performance_cycle',
      targetType: 'PerformanceCycle', targetId: () => req.params.id,
    }, async () => {
      const { cycle } = await hr.closePerformanceCycle(req.params.id);
      return { payload: { cycle } };
    });
  });

  router.get('/performance-reviews', async (req: Request, res: Response) => {
    try {
      const parsed = parseOptionalQueryStrings(req.query as Record<string, unknown>, ['cycleId', 'userId', 'status']);
      if (!parsed.ok) {
        return rejectInvalidInput(res, parsed);
      }
      const reviews = await hr.listPerformanceReviews(parsed.values);
      res.json({ ok: true, reviews });
    } catch (err: any) {
      const r = safeRouteError(err, { fallbackCode: 'HR_REVIEWS_FETCH_FAILED' });
      res.status(r.status).json({ ok: false, error: r.code, message: r.message });
    }
  });

  router.put('/performance-reviews', async (req: Request, res: Response) => {
    await audited(req, res, {
      source: 'route:hr:upsert_performance_review', operation: 'upsert_performance_review',
      targetType: 'PerformanceReview', targetId: () => `${req.body?.cycleId || ''}:${req.body?.userId || ''}`,
    }, async () => {
      const { review } = await hr.upsertPerformanceReview(req.body || {});
      return { payload: { review } };
    });
  });

  router.post('/performance-reviews/:id/submit', async (req: Request, res: Response) => {
    await audited(req, res, {
      source: 'route:hr:submit_performance_review', operation: 'submit_performance_review',
      targetType: 'PerformanceReview', targetId: () => req.params.id,
    }, async () => {
      const { review } = await hr.submitPerformanceReview(req.params.id);
      return { payload: { review } };
    });
  });

  router.post('/performance-reviews/:id/confirm', async (req: Request, res: Response) => {
    await audited(req, res, {
      source: 'route:hr:confirm_performance_review', operation: 'confirm_performance_review',
      targetType: 'PerformanceReview', targetId: () => req.params.id,
    }, async () => {
      const { review } = await hr.confirmPerformanceReview(req.params.id, {
        ...req.body,
        reviewerId: actorIdFromRequest(req),
      });
      return { payload: { review } };
    });
  });

  // ── C3e 培训 ──
  router.get('/training-courses', async (req: Request, res: Response) => {
    try {
      const statusParam = asOptionalQueryString(req.query.status, 'status');
      if (!statusParam.ok) {
        return rejectInvalidInput(res, statusParam);
      }
      const courses = await hr.listTrainingCourses({ status: statusParam.value });
      res.json({ ok: true, courses });
    } catch (err: any) {
      const r = safeRouteError(err, { fallbackCode: 'HR_COURSES_FETCH_FAILED' });
      res.status(r.status).json({ ok: false, error: r.code, message: r.message });
    }
  });

  router.post('/training-courses', async (req: Request, res: Response) => {
    await audited(req, res, {
      source: 'route:hr:create_training_course', operation: 'create_training_course',
      targetType: 'TrainingCourse', targetId: () => req.body?.title || 'unknown',
    }, async () => {
      const { course } = await hr.createTrainingCourse(req.body || {});
      return { payload: { course } };
    });
  });

  router.patch('/training-courses/:id', async (req: Request, res: Response) => {
    await audited(req, res, {
      source: 'route:hr:update_training_course', operation: 'update_training_course',
      targetType: 'TrainingCourse', targetId: () => req.params.id,
    }, async () => {
      const { course } = await hr.updateTrainingCourse(req.params.id, req.body || {});
      return { payload: { course } };
    });
  });

  router.delete('/training-courses/:id', async (req: Request, res: Response) => {
    await audited(req, res, {
      source: 'route:hr:delete_training_course', operation: 'delete_training_course',
      targetType: 'TrainingCourse', targetId: () => req.params.id,
    }, async () => ({ payload: await hr.deleteTrainingCourse(req.params.id) }));
  });

  router.get('/training-enrollments', async (req: Request, res: Response) => {
    try {
      const parsed = parseOptionalQueryStrings(req.query as Record<string, unknown>, ['courseId', 'userId']);
      if (!parsed.ok) {
        return rejectInvalidInput(res, parsed);
      }
      const enrollments = await hr.listEnrollments(parsed.values);
      res.json({ ok: true, enrollments });
    } catch (err: any) {
      const r = safeRouteError(err, { fallbackCode: 'HR_ENROLLMENTS_FETCH_FAILED' });
      res.status(r.status).json({ ok: false, error: r.code, message: r.message });
    }
  });

  router.post('/training-courses/:id/enroll', async (req: Request, res: Response) => {
    await audited(req, res, {
      source: 'route:hr:enroll_training', operation: 'enroll_training',
      targetType: 'TrainingEnrollment', targetId: () => `${req.params.id}:${req.body?.userId || ''}`,
    }, async () => {
      const { enrollment } = await hr.enrollTraining(req.params.id, req.body?.userId);
      return { payload: { enrollment } };
    });
  });

  router.patch('/training-enrollments/:id', async (req: Request, res: Response) => {
    await audited(req, res, {
      source: 'route:hr:update_enrollment', operation: 'update_enrollment',
      targetType: 'TrainingEnrollment', targetId: () => req.params.id,
    }, async () => {
      const { enrollment } = await hr.updateEnrollment(req.params.id, req.body || {});
      return { payload: { enrollment } };
    });
  });

  return router;
}
