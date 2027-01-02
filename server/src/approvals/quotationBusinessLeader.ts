import { teamBusinessFamilies } from '../hr/departmentBusinessAttributes';
import { createPermissionService } from '../auth/permissionService';
import { currentCompanyId, runWithCompanyContext } from '../auth/requestCompanyContext';

export interface ResolveQuotationBusinessLeaderOptions {
  companyId?: string | null;
}

function normalizeCompanyId(value: unknown): string | null | undefined {
  if (value === undefined) return undefined;
  if (value === null) return null;
  if (typeof value !== 'string' || !value.trim()) return null;
  return value.trim();
}

/** Resolve from live organisation data; neither payload nor browser can nominate a reviewer. */
export async function resolveQuotationBusinessLeader(
  db: any,
  quotationId: string,
  options: ResolveQuotationBusinessLeaderOptions = {},
) {
  const fail = (message: string): never => { throw Object.assign(new Error(message), { code: 'NO_REVIEWER_RESOLVED', statusCode: 409 }); };
  const ctxCompanyId = normalizeCompanyId(currentCompanyId());
  const optCompanyId = normalizeCompanyId(options.companyId);
  if (ctxCompanyId === null || optCompanyId === null) return fail('当前会话未绑定有效公司，无法解析报价业务负责人。');
  if (ctxCompanyId !== undefined && optCompanyId !== undefined && ctxCompanyId !== optCompanyId) {
    return fail('当前会话与公司上下文不一致，无法解析报价业务负责人。');
  }
  const requestedCompanyId = optCompanyId !== undefined ? optCompanyId : ctxCompanyId;

  const quote = await db.quotation.findUnique({ where: { id: quotationId } });
  if (!quote || quote.deletedAt != null) return fail('报价不存在或已归档。');

  const quoteCompanyId = quote.companyId !== undefined && quote.companyId !== null
    ? normalizeCompanyId(quote.companyId)
    : undefined;
  if (quoteCompanyId === null) return fail('报价所属公司无效，无法解析业务负责人。');
  if (requestedCompanyId !== undefined && quoteCompanyId !== undefined && requestedCompanyId !== quoteCompanyId) {
    return fail('报价不属于当前公司，无法解析业务负责人。');
  }
  const companyId = requestedCompanyId ?? quoteCompanyId;

  if (companyId && quote.departmentId && typeof db.department?.findUnique === 'function') {
    const quoteDept = await db.department.findUnique({
      where: { id: quote.departmentId },
      select: { id: true, companyId: true },
    });
    if (!quoteDept || quoteDept.companyId !== companyId) {
      return fail('报价所属部门不属于当前公司，无法解析业务负责人。');
    }
  }

  const family = quote.quotationType === 'Fabric' ? 'fabric' : quote.quotationType === 'Garment' ? 'garment' : null;
  if (!family) return fail('请先确认报价属于面料或成衣。');
  if (!quote.ownerId) return fail('请先为报价指定负责业务员。');

  const activeMemberWhere = companyId ? { companyMembers: { some: { companyId, status: 'active' } } } : {};
  const owner = await db.userAccount.findFirst({
    where: { id: quote.ownerId, status: 'active', deletedAt: null, ...activeMemberWhere },
  });
  if (!owner) return fail('报价负责业务员已停用，请先核对归属。');

  let departmentId: string | null = owner.primaryDeptId ?? null;
  if (companyId) {
    const readDept = async (id: string) => {
      const row = await db.department.findUnique({
        where: { id },
        select: { id: true, status: true, companyId: true },
      });
      return row && row.companyId === companyId ? row : null;
    };
    const OWNER_ROLE_CAP = 200;
    const rows = await db.userRole.findMany({
      where: { userId: owner.id, role: { companyId } },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      take: OWNER_ROLE_CAP + 1,
      select: { departmentId: true },
    });
    if (rows.length > OWNER_ROLE_CAP) return fail('报价负责业务员当前公司岗位记录超出安全核验上限，请先核对。');
    if (rows.length > 0) {
      const seen = new Set<string>();
      const activeDepts: Array<{ id: string; status: string; companyId: string | null }> = [];
      for (const row of rows) {
        if (!row.departmentId || seen.has(row.departmentId)) continue;
        seen.add(row.departmentId);
        const candidate = await readDept(row.departmentId);
        if (candidate && candidate.status === 'active') activeDepts.push(candidate);
      }
      if (activeDepts.length > 1) return fail('报价负责业务员在当前公司部门归属不唯一，请先核对。');
      // Align with approvalRoutingService: company role assignments override shared primaryDeptId.
      departmentId = activeDepts[0]?.id ?? null;
    } else if (departmentId) {
      const primaryDept = await readDept(departmentId);
      departmentId = primaryDept && primaryDept.status === 'active' ? primaryDept.id : null;
    }
    if (!departmentId) return fail('报价负责业务员未分配当前公司有效部门，请先核对归属。');
  } else if (!departmentId) {
    return fail('报价负责业务员未分配有效部门，请先核对归属。');
  }

  const TEAM_CAP = 200;
  const teams = await db.team.findMany({
    where: {
      status: 'active',
      deletedAt: null,
      departmentId,
      ...(companyId ? { department: { companyId, status: 'active' } } : {}),
      members: { some: { userId: owner.id, leftAt: null } },
    },
    include: { department: true },
    orderBy: { id: 'asc' },
    take: TEAM_CAP + 1,
  });
  if (teams.length > TEAM_CAP) return fail('对应业务团队数量超出安全解析上限，请先核对团队归属。');
  const candidates = teams.filter((team: any) =>
    (!companyId || team.department?.companyId === companyId)
    && teamBusinessFamilies(team).includes(family));
  const headIds = [...new Set<string>(candidates.map((team: any) => team.leaderId).filter(Boolean))];
  if (headIds.length !== 1 || candidates.some((team: any) => !team.leaderId)) return fail('对应业务团队负责人未配置或不唯一，请先核对负责人。');
  const reviewerId = headIds[0];
  const head = await db.userAccount.findFirst({
    where: { id: reviewerId, status: 'active', deletedAt: null, ...activeMemberWhere },
  });
  const permissions = head && await (companyId
    ? runWithCompanyContext(
      companyId,
      () => createPermissionService({ prisma: db }).getUserPermissionContext(reviewerId),
    )
    : createPermissionService({ prisma: db }).getUserPermissionContext(reviewerId));
  if (!head || !permissions?.scopes.includes('quotations:write')) return fail('对应业务负责人已停用或缺少报价权限。');
  return { reviewerId, route: 'QUOTATION_BUSINESS_HEAD', departmentSnapshotId: departmentId, quotationId, family, quotationOwnerId: quote.ownerId };
}

export async function canSelfConfirmQuotation(
  db: any,
  approval: any,
  actorId: string,
  options: ResolveQuotationBusinessLeaderOptions = {},
) {
  if (approval.actionType !== 'quotation:total_approve' || approval.targetType !== 'Quotation'
    || approval.requesterId !== actorId || approval.reviewerId !== actorId || !approval.targetId) return false;
  const ctxCompanyId = normalizeCompanyId(currentCompanyId());
  const optCompanyId = normalizeCompanyId(options.companyId);
  if (ctxCompanyId === null || optCompanyId === null) return false;
  if (ctxCompanyId !== undefined && optCompanyId !== undefined && ctxCompanyId !== optCompanyId) return false;
  const requestedCompanyId = optCompanyId !== undefined ? optCompanyId : ctxCompanyId;
  const approvalCompanyId = approval.companyId !== undefined && approval.companyId !== null
    ? normalizeCompanyId(approval.companyId)
    : undefined;
  if (approvalCompanyId === null) return false;
  if (requestedCompanyId !== undefined && approvalCompanyId !== undefined && requestedCompanyId !== approvalCompanyId) return false;
  const companyId = requestedCompanyId ?? approvalCompanyId;
  const leader = await resolveQuotationBusinessLeader(
    db,
    approval.targetId,
    companyId !== undefined ? { companyId } : undefined,
  );
  return leader.reviewerId === actorId && leader.quotationOwnerId === actorId;
}
