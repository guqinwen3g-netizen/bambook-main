import type { TokenPayload } from '../auth/service';
import { teamBusinessFamilies } from '../hr/departmentBusinessAttributes';
export { teamBusinessFamilies } from '../hr/departmentBusinessAttributes';
import { businessError } from '../shared/errorCodes';
import { SYSTEM_ROLE_IDS } from '../_shared/rolePermissionMatrix';
import { currentCompanyId } from '../auth/requestCompanyContext';
import { isAgentActor } from '../mist/agentDelegation';

const INTERNAL_ROLE_QUERY_CAP = 200;
const INTERNAL_TEAM_MEMBER_CAP = 500;

export const INTERNAL_ORDER_FIELDS = ['orderPurpose', 'internalPurpose', 'internalDemandTeamId', 'internalReceiverId'] as const;
export const isInternalOrderPurpose = (value: unknown) => value === 'internal_stock' || value === 'internal_fabric_supply';
/** Only use actors freshly resolved from the current account, never request role claims. */
export const hasAllInternalBusinessTeams = (actor: TokenPayload, companyId?: string | null) => {
  if (actor.authorizationLoaded !== true || !Array.isArray(actor.roleIds)) return false;
  const rawCtx = currentCompanyId();
  const rawActor = actor.companyId;
  if (
    (typeof companyId === 'string' && !companyId.trim())
    || (typeof rawCtx === 'string' && !rawCtx.trim())
    || (typeof rawActor === 'string' && !rawActor.trim())
  ) return false;
  const normExplicit = typeof companyId === 'string' ? companyId.trim() : companyId;
  const normCtx = typeof rawCtx === 'string' ? rawCtx.trim() : rawCtx;
  const normActor = typeof rawActor === 'string' ? rawActor.trim() : rawActor;
  if (normCtx !== undefined && normExplicit !== undefined && normCtx !== normExplicit) return false;
  if (normCtx !== undefined && normActor !== undefined && normCtx !== normActor) return false;
  if (normExplicit !== undefined && normActor !== undefined && normExplicit !== normActor) return false;
  const scopedCompany = normExplicit !== undefined ? normExplicit : (normCtx !== undefined ? normCtx : normActor);
  if (scopedCompany === null) return false;
  const normalized = typeof scopedCompany === 'string' ? scopedCompany : undefined;
  return actor.roleIds.some(roleId => typeof roleId === 'string'
    && (normalized ? roleId === `${SYSTEM_ROLE_IDS.SUPER_ADMIN}@${normalized}` : roleId === SYSTEM_ROLE_IDS.SUPER_ADMIN));
};

async function resolveInternalOrderCompanyScope(
  db: any,
  explicitCompanyId?: string | null,
): Promise<{ mode: 'scoped'; companyId: string } | { mode: 'legacy'; companyId: undefined } | { mode: 'missing_fail_closed'; companyId: null }> {
  const ctxRaw = currentCompanyId();
  if (typeof ctxRaw === 'string' && !ctxRaw.trim()) return { mode: 'missing_fail_closed', companyId: null };
  if (typeof explicitCompanyId === 'string' && !explicitCompanyId.trim()) return { mode: 'missing_fail_closed', companyId: null };
  const ctxNorm = typeof ctxRaw === 'string' ? ctxRaw.trim() : ctxRaw;
  const expNorm = typeof explicitCompanyId === 'string' ? explicitCompanyId.trim() : explicitCompanyId;
  if (ctxNorm !== undefined && expNorm !== undefined && ctxNorm !== expNorm) {
    return { mode: 'missing_fail_closed', companyId: null };
  }
  const raw = expNorm !== undefined ? expNorm : ctxNorm;
  if (raw === null) return { mode: 'missing_fail_closed', companyId: null };
  if (typeof raw === 'string') return { mode: 'scoped', companyId: raw };
  if (typeof db.company?.count === 'function' && await db.company.count() > 0) return { mode: 'missing_fail_closed', companyId: null };
  return { mode: 'legacy', companyId: undefined };
}
export function internalBusinessTeamFamily(team: any): 'fabric' | 'garment' | null {
  return teamBusinessFamilies(team)[0] ?? null;
}
export function orderBusinessFamily(order: { businessLine?: unknown; type?: unknown }): 'fabric' | 'garment' {
  const value = String(order.businessLine || order.type || '').trim().toLowerCase();
  if (value === 'fabric' || value === 'garment') return value;
  throw businessError('INVALID_INPUT', '请明确订单业务域。');
}
const required = (value: unknown, label: string) => {
  if (typeof value !== 'string' || !value.trim() || value.trim().length > 500)
    throw businessError('INVALID_INPUT', `请填写${label}。`);
  return value.trim();
};

/** Actual organizational facts only. No names, JWT roles or client member lists grant access. */
export async function currentInternalDemand(db: any, order: any, companyId?: string | null) {
  const purpose = required(order.internalPurpose, '内部用途');
  const teamId = required(order.internalDemandTeamId, '实际需求团队');
  const receiverId = required(order.internalReceiverId, '接收负责人');
  const scope = await resolveInternalOrderCompanyScope(db, companyId);
  if (scope.mode === 'missing_fail_closed') throw businessError('CONFLICT', '当前会话未绑定有效公司，无法核验需求团队。');
  const scopedCompany = scope.companyId;
  const team = await db.team.findFirst({
    where: { id: teamId, status: 'active', deletedAt: null, ...(scopedCompany ? { department: { companyId: scopedCompany } } : {}) },
    include: { department: true },
  });
  const member = await db.teamMember.findFirst({ where: { teamId, userId: receiverId, leftAt: null } });
  const receiver = await db.userAccount.findFirst({
    where: {
      id: receiverId,
      status: 'active',
      deletedAt: null,
      ...(scopedCompany ? { companyMembers: { some: { companyId: scopedCompany, status: 'active' } } } : {}),
    },
  });
  let receiverInDept = false;
  if (team && member && receiver) {
    if (scopedCompany) {
      if (team.department?.companyId === scopedCompany && typeof db.userRole?.findMany === 'function') {
        const roleRows = await db.userRole.findMany({
          where: { userId: receiverId, role: { companyId: scopedCompany } },
          select: { departmentId: true, role: { select: { companyId: true } } },
          orderBy: { id: 'asc' },
          take: INTERNAL_ROLE_QUERY_CAP + 1,
        });
        if (roleRows.length > INTERNAL_ROLE_QUERY_CAP) {
          throw businessError('AUTHORIZATION_UNAVAILABLE', '接收负责人岗位记录超出安全上限，请联系管理员核对。');
        }
        receiverInDept = roleRows.some((row: any) => (!row.role || row.role.companyId === scopedCompany) && row.departmentId === team.departmentId);
      }
    } else {
      receiverInDept = receiver.primaryDeptId === team.departmentId;
    }
  }
  if (!team || !member || !receiver || !receiverInDept) throw businessError('CONFLICT', '需求团队或接收负责人已失效，请重新选择实际团队成员。');
  const families = teamBusinessFamilies(team);
  if (!families.length) throw businessError('INVALID_INPUT', '内部订单需求团队须为面料或成衣业务组。');
  if (order.orderPurpose === 'internal_fabric_supply' && !families.includes('garment'))
    throw businessError('INVALID_INPUT', '内部面料供给须明确实际成衣需求团队。');
  return { purpose, team, receiver };
}

export async function assertActorBusinessTeam(db: any, actor: TokenPayload, family: 'fabric' | 'garment', companyId?: string | null) {
  if (actor.platformOnly === true || isAgentActor(actor)) {
    throw businessError('FORBIDDEN', '当前会话不能直接办理内部订单业务组操作。');
  }
  const rawCtx = currentCompanyId();
  const rawActor = actor.companyId;
  if (
    (typeof rawCtx === 'string' && !rawCtx.trim())
    || (typeof rawActor === 'string' && !rawActor.trim())
    || (typeof companyId === 'string' && !companyId.trim())
  ) {
    throw businessError('FORBIDDEN', '当前会话或公司上下文标识无效。');
  }
  const normCtx = typeof rawCtx === 'string' ? rawCtx.trim() : rawCtx;
  const normActor = typeof rawActor === 'string' ? rawActor.trim() : rawActor;
  const normExplicit = typeof companyId === 'string' ? companyId.trim() : companyId;
  if (
    (normCtx !== undefined && normActor !== undefined && normCtx !== normActor)
    || (normCtx !== undefined && normExplicit !== undefined && normCtx !== normExplicit)
    || (normExplicit !== undefined && normActor !== undefined && normExplicit !== normActor)
  ) {
    throw businessError('FORBIDDEN', '当前会话与公司上下文不一致。');
  }
  const requestedCompany = normExplicit !== undefined ? normExplicit : (normCtx !== undefined ? normCtx : normActor);
  const scope = await resolveInternalOrderCompanyScope(db, requestedCompany);
  if (scope.mode === 'missing_fail_closed') throw businessError('FORBIDDEN', '当前会话未绑定有效公司，无法核验内部订单业务组。');
  const scopedCompany = scope.companyId;
  if (hasAllInternalBusinessTeams(actor, scopedCompany)) return;
  const account = await db.userAccount.findFirst({
    where: {
      id: actor.userId,
      status: 'active',
      deletedAt: null,
      ...(scopedCompany ? { companyMembers: { some: { companyId: scopedCompany, status: 'active' } } } : {}),
    },
    include: { primaryDepartment: true },
  });
  const memberships = await db.teamMember.findMany({
    where: {
      userId: actor.userId,
      leftAt: null,
      team: { status: 'active', deletedAt: null, ...(scopedCompany ? { department: { companyId: scopedCompany } } : {}) },
    },
    include: { team: { include: { department: true } } },
    orderBy: { id: 'asc' },
    take: INTERNAL_TEAM_MEMBER_CAP + 1,
  });
  if (memberships.length > INTERNAL_TEAM_MEMBER_CAP) {
    throw businessError('AUTHORIZATION_UNAVAILABLE', '业务小组成员记录超出安全上限，请联系管理员核对。');
  }
  if (scopedCompany) {
    const roleRows = account && typeof db.userRole?.findMany === 'function'
      ? await db.userRole.findMany({
          where: { userId: actor.userId, role: { companyId: scopedCompany } },
          select: { departmentId: true, role: { select: { companyId: true } } },
          orderBy: { id: 'asc' },
          take: INTERNAL_ROLE_QUERY_CAP + 1,
        })
      : [];
    if (roleRows.length > INTERNAL_ROLE_QUERY_CAP) {
      throw businessError('AUTHORIZATION_UNAVAILABLE', '账号岗位记录超出安全上限，请联系管理员核对。');
    }
    const companyDeptIds = new Set(
      roleRows
        .filter((row: any) => (!row.role || row.role.companyId === scopedCompany) && typeof row.departmentId === 'string' && row.departmentId)
        .map((row: any) => row.departmentId),
    );
    if (!memberships.some((row: any) => row.team?.department?.companyId === scopedCompany
      && companyDeptIds.has(row.team?.departmentId)
      && row.team?.status === 'active'
      && row.team.deletedAt == null
      && teamBusinessFamilies(row.team).includes(family)))
      throw businessError('FORBIDDEN', `内部${family === 'fabric' ? '面料' : '成衣'}订单须由实际对应业务组建立。`);
    return;
  }
  if (!memberships.some((row: any) => account?.primaryDeptId && row.team?.departmentId === account.primaryDeptId && row.team?.status === 'active' && row.team.deletedAt == null && teamBusinessFamilies(row.team).includes(family)))
    throw businessError('FORBIDDEN', `内部${family === 'fabric' ? '面料' : '成衣'}订单须由实际对应业务组建立。`);
}

/** Run under the caller's fresh order actor + L2 transaction, before persistence. */
export async function normalizeInternalOrderInput(db: any, actor: TokenPayload, input: Record<string, unknown>, previous?: any, companyId?: string | null) {
  const touched = INTERNAL_ORDER_FIELDS.some(key => Object.prototype.hasOwnProperty.call(input, key));
  if (previous && !touched && !isInternalOrderPurpose(previous.orderPurpose)) return {};
  const effective = { ...(previous || {}), ...input };
  const purpose = effective.orderPurpose ?? 'external';
  if (!['external', 'internal_stock', 'internal_fabric_supply'].includes(purpose))
    throw businessError('INVALID_INPUT', '订单用途未识别。');
  if (!isInternalOrderPurpose(purpose)) return { orderPurpose: 'external', internalPurpose: null, internalDemandTeamId: null, internalReceiverId: null };
  if (actor.platformOnly === true || isAgentActor(actor)) {
    throw businessError('FORBIDDEN', '当前会话不能直接办理内部订单业务。');
  }
  const family = orderBusinessFamily(effective);
  if (purpose === 'internal_fabric_supply' && family !== 'fabric') throw businessError('INVALID_INPUT', '内部面料供给单由面料业务建立，成衣订单只引用准确面料行。');
  const rawCtx = currentCompanyId();
  const rawActor = actor.companyId;
  if (
    (typeof companyId === 'string' && !companyId.trim())
    || (typeof rawCtx === 'string' && !rawCtx.trim())
    || (typeof rawActor === 'string' && !rawActor.trim())
  ) {
    throw businessError('FORBIDDEN', '当前会话或公司上下文标识无效。');
  }
  const normExplicit = typeof companyId === 'string' ? companyId.trim() : companyId;
  const normCtx = typeof rawCtx === 'string' ? rawCtx.trim() : rawCtx;
  const normActor = typeof rawActor === 'string' ? rawActor.trim() : rawActor;
  if (
    (normCtx !== undefined && normExplicit !== undefined && normCtx !== normExplicit)
    || (normCtx !== undefined && normActor !== undefined && normCtx !== normActor)
    || (normExplicit !== undefined && normActor !== undefined && normExplicit !== normActor)
  ) {
    throw businessError('FORBIDDEN', '当前会话与公司上下文不一致。');
  }
  const resolvedCompany = normExplicit !== undefined ? normExplicit : (normCtx !== undefined ? normCtx : normActor);
  await assertActorBusinessTeam(db, actor, family, resolvedCompany);
  const demand = await currentInternalDemand(db, { ...effective, orderPurpose: purpose }, resolvedCompany);
  if (effective.poNumber != null && String(effective.poNumber).trim()) throw businessError('INVALID_INPUT', '内部单不填写外部 PO。');
  if (effective.customerRelationId != null && String(effective.customerRelationId).trim()) throw businessError('INVALID_INPUT', '内部单不绑定虚构客户关系。');
  return { orderPurpose: purpose, internalPurpose: demand.purpose, internalDemandTeamId: demand.team.id,
    internalReceiverId: demand.receiver.id, customer: demand.team.name, customerRelationId: null, poNumber: null,
  };
}
