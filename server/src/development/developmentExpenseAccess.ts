import type { TokenPayload } from '../auth/service';
import { currentCompanyId } from '../auth/requestCompanyContext';
import { createPermissionService } from '../auth/permissionService';
import { isTokenRevoked } from '../auth/sessionRevocation';
import { isCurrentSessionRevoked } from '../auth/currentSessionRevocation';
import { isAgentActor } from '../mist/agentDelegation';
import { createTeamShareService } from '../teams/teamShareService';
import { resolveWriteKind } from '../_shared/rolePermissionMatrix';
import { httpStatusOfCode } from '../shared/errorCodes';

function denied(code = 'DEVELOPMENT_NOT_ACCESSIBLE', status = 404): never {
  throw Object.assign(new Error('开发费用来源不存在或无权操作'), {code,status,httpStatus:status,statusCode:status});
}
async function assertCallerSessionNotRevoked(tx: any, actor: TokenPayload, userMetadata: unknown): Promise<void> {
  const issuedAt = typeof actor.credentialIssuedAt === 'number' && Number.isFinite(actor.credentialIssuedAt)
    ? actor.credentialIssuedAt
    : typeof (actor as any)?.iat === 'number' && Number.isFinite((actor as any).iat)
      ? (actor as any).iat
      : undefined;
  if ((issuedAt !== undefined || actor.credentialVersion !== undefined) && isTokenRevoked(userMetadata, issuedAt, actor.credentialVersion)) {
    denied('SESSION_REVOKED', httpStatusOfCode('SESSION_REVOKED'));
  }
  if (actor.sessionId && typeof tx?.authSessionRevocation?.findUnique === 'function') {
    let revoked = false;
    try {
      revoked = await isCurrentSessionRevoked(tx, actor);
    } catch {
      denied('AUTHORIZATION_UNAVAILABLE', httpStatusOfCode('AUTHORIZATION_UNAVAILABLE'));
    }
    if (revoked) denied('SESSION_REVOKED', httpStatusOfCode('SESSION_REVOKED'));
  }
}
const normalizeOptCompanyId = (value: unknown): string | null | undefined =>
  value === undefined ? undefined : (typeof value === 'string' && value.trim() ? value.trim() : null);
function resolveActorCompanyScope(actor?: Pick<TokenPayload, 'companyId' | 'platformCompany'> | null) {
  const rawCtxCompanyId = currentCompanyId();
  const rawActorCompanyId = actor?.companyId;
  if (rawCtxCompanyId === null || rawActorCompanyId === null || (typeof rawCtxCompanyId === 'string' && !rawCtxCompanyId.trim()) || (typeof rawActorCompanyId === 'string' && !rawActorCompanyId.trim())) {
    denied('FORBIDDEN', 403);
  }
  const ctxCompanyId = normalizeOptCompanyId(rawCtxCompanyId);
  const actorCompanyId = normalizeOptCompanyId(rawActorCompanyId);
  if (ctxCompanyId !== undefined && actorCompanyId !== undefined && ctxCompanyId !== actorCompanyId) {
    denied('FORBIDDEN', 403);
  }
  const companyId = actorCompanyId !== undefined ? actorCompanyId : ctxCompanyId;
  const platformCompany = companyId && actor?.platformCompany?.companyId === companyId ? actor.platformCompany : undefined;
  return { companyId, platformCompany };
}
/** Use the supplied transaction for source rechecks; library-visible customers are not business-visible. */
export async function assertDevelopmentExpenseAccess(
  tx:any,
  actor:TokenPayload|null|undefined,
  caseId:string,
  mode:'read'|'write',
  options:{isTargetCheck?:boolean}={},
) {
  if (!actor?.userId) denied('UNAUTHORIZED',401);
  if (actor.platformOnly === true) denied('FORBIDDEN',403);
  if (mode === 'write' && isAgentActor(actor)) denied('FORBIDDEN',403);
  const permissions=createPermissionService({prisma:tx});
  const requiredScope = mode==='write'?'products:write':'products:read';
  if (!permissions.hasScope(actor,requiredScope)) denied('FORBIDDEN',403);
  const { companyId, platformCompany } = resolveActorCompanyScope(actor);
  const user=await tx.userAccount.findFirst({where:{id:actor.userId,deletedAt:null,status:'active'},select:{id:true,displayName:true,metadata:true}});
  if(!user)denied('FORBIDDEN',403);
  if (!options.isTargetCheck) {
    await assertCallerSessionNotRevoked(tx, actor, (user as any).metadata);
  }
  const scopeOpts = companyId !== undefined || platformCompany
    ? { ...(companyId !== undefined ? { companyId } : {}), ...(platformCompany ? { platformCompany } : {}) }
    : undefined;
  const current = scopeOpts
    ? await permissions.getUserPermissionContext(actor.userId, scopeOpts)
    : await permissions.getUserPermissionContext(actor.userId);
  if(!current?.scopes.includes(requiredScope))denied('FORBIDDEN',403);
  actor={
    userId:actor.userId,
    displayName:user.displayName,
    roles:current.legacyRoleCodes,
    roleIds:current.roleIds,
    permissions:current.scopes,
    departmentIds:current.departmentIds,
    ...(companyId !== undefined ? { companyId } : {}),
    ...(platformCompany ? { platformCompany } : {}),
    ...(actor.permissionCeiling !== undefined ? { permissionCeiling: [...actor.permissionCeiling] } : {}),
    authorizationLoaded: true,
  };
  if (!permissions.hasScope(actor, requiredScope)) denied('FORBIDDEN', 403);

  const development=await tx.developmentCase.findFirst({where:{id:caseId,deletedAt:null}});
  if (!development) denied();
  if (!development.customerRelationId) {
    const resolver=await permissions.getDataScopeResolver(actor,'relations');
    if (resolveWriteKind(resolver.rule)!=='all') denied();
    return development;
  }
  const customer=await tx.relation.findFirst({where:{id:development.customerRelationId,deletedAt:null},select:{id:true}});
  if (!customer) denied();
  const access=await createTeamShareService(tx).resolveRelationAccess(actor,customer.id,{fresh:mode==='write'});
  if (mode==='write' ? !['owner','team-followup'].includes(access) : access==='none') denied();
  return development;
}

export async function assertDevelopmentExpenseAssignee(tx:any, actor:TokenPayload|null|undefined, caseId:string, userId:string) {
  await assertDevelopmentExpenseAccess(tx,actor,caseId,'write');
  const { companyId } = resolveActorCompanyScope(actor);
  const user=await tx.userAccount.findFirst({where:{id:userId,deletedAt:null,status:'active'},select:{id:true,displayName:true}});
  if (!user) denied('INVALID_ASSIGNEE',400);
  const permissions=createPermissionService({prisma:tx});
  const context = companyId !== undefined
    ? await permissions.getUserPermissionContext(userId, { companyId })
    : await permissions.getUserPermissionContext(userId);
  if (!context) denied('INVALID_ASSIGNEE',400);
  const assignee:TokenPayload={
    userId,
    displayName:user.displayName,
    roles:context.legacyRoleCodes,
    roleIds:context.roleIds,
    permissions:context.scopes,
    departmentIds:context.departmentIds,
    ...(companyId !== undefined ? { companyId } : {}),
    authorizationLoaded: true,
  };
  // Explicitly use current DB scopes: an empty set must not regain code-default roles.
  if (!context.scopes.includes('products:write')) denied('INVALID_ASSIGNEE',400);
  await assertDevelopmentExpenseAccess(tx,assignee,caseId,'write',{isTargetCheck:true});
  return user;
}

/** Resolve the recipient from current DB permissions, not cached role names or caller-supplied scopes. */
export async function assertDevelopmentFinanceRecipient(
  tx:any,
  caseId:string,
  userId:string,
  options:{fresh?:boolean;companyId?:string|null;platformCompany?:TokenPayload['platformCompany'];permissionCeiling?:string[]}={},
) {
  const rawCtxCompanyId = currentCompanyId();
  const rawOptCompanyId = options.companyId;
  if (rawCtxCompanyId === null || rawOptCompanyId === null || (typeof rawCtxCompanyId === 'string' && !rawCtxCompanyId.trim()) || (typeof rawOptCompanyId === 'string' && !rawOptCompanyId.trim())) {
    denied('FORBIDDEN', 403);
  }
  const ctxCompanyId = normalizeOptCompanyId(rawCtxCompanyId);
  const optCompanyId = normalizeOptCompanyId(rawOptCompanyId);
  if (ctxCompanyId !== undefined && optCompanyId !== undefined && ctxCompanyId !== optCompanyId) {
    denied('INVALID_FINANCE_RECIPIENT', 400);
  }
  const companyId = optCompanyId !== undefined ? optCompanyId : ctxCompanyId;
  const platformCompany = companyId && options.platformCompany?.companyId === companyId ? options.platformCompany : undefined;
  const user=await tx.userAccount.findFirst({where:{id:userId,deletedAt:null,status:'active'},select:{id:true,displayName:true}});
  if(!user) denied('INVALID_FINANCE_RECIPIENT',400);
  const permissions=createPermissionService({prisma:tx});
  const scopeOpts = companyId !== undefined || platformCompany
    ? { ...(companyId !== undefined ? { companyId } : {}), ...(platformCompany ? { platformCompany } : {}) }
    : undefined;
  const current = scopeOpts
    ? await permissions.getUserPermissionContext(userId, scopeOpts)
    : await permissions.getUserPermissionContext(userId);
  if(!current||!current.scopes.includes('invoices:read')||!current.scopes.includes('invoices:write')) denied('INVALID_FINANCE_RECIPIENT',400);
  const actor:TokenPayload={
    userId,
    displayName:user.displayName,
    roles:current.legacyRoleCodes,
    roleIds:current.roleIds,
    permissions:current.scopes,
    departmentIds:current.departmentIds,
    ...(companyId !== undefined ? { companyId } : {}),
    ...(platformCompany ? { platformCompany } : {}),
    ...(options.permissionCeiling !== undefined ? { permissionCeiling: [...options.permissionCeiling] } : {}),
    authorizationLoaded: true,
  };
  if (!permissions.hasScope(actor, 'invoices:read') || !permissions.hasScope(actor, 'invoices:write')) {
    denied('INVALID_FINANCE_RECIPIENT', 400);
  }
  const development=await tx.developmentCase.findFirst({where:{id:caseId,deletedAt:null}});
  if(!development?.customerRelationId) denied('INVALID_FINANCE_RECIPIENT',400);
  const customer=await tx.relation.findFirst({where:{id:development.customerRelationId,deletedAt:null},select:{id:true}});
  if(!customer) denied('INVALID_FINANCE_RECIPIENT',400);
  const resolver=await permissions.getDataScopeResolver(actor,'invoices');
  if(resolveWriteKind(resolver.rule)!=='all') {
    const access=await createTeamShareService(tx).resolveRelationAccess(actor,customer.id,{fresh:options.fresh});
    if(!['owner','team-followup'].includes(access)) denied('INVALID_FINANCE_RECIPIENT',400);
  }
  return {id:user.id,displayName:user.displayName};
}

/** A recipient's DB grant cannot expand the verified session's signed ceiling. */
export async function assertDevelopmentFinanceWriteAccess(tx:any, actor:TokenPayload|null|undefined, caseId:string) {
  if (!actor?.userId) denied('UNAUTHORIZED',httpStatusOfCode('UNAUTHORIZED'));
  if (actor.platformOnly === true || isAgentActor(actor)) denied('FORBIDDEN',httpStatusOfCode('FORBIDDEN'));
  const permissions=createPermissionService({prisma:tx});
  if (!permissions.hasScope(actor,'invoices:read') || !permissions.hasScope(actor,'invoices:write')) denied('FORBIDDEN',httpStatusOfCode('FORBIDDEN'));
  const { companyId, platformCompany } = resolveActorCompanyScope(actor);
  const callerUser = await tx.userAccount.findFirst({
    where: { id: actor.userId, deletedAt: null, status: 'active' },
    select: { id: true, metadata: true },
  });
  if (!callerUser) denied('FORBIDDEN', httpStatusOfCode('FORBIDDEN'));
  await assertCallerSessionNotRevoked(tx, actor, (callerUser as any).metadata);
  try {
    return await assertDevelopmentFinanceRecipient(tx, caseId, actor.userId, {
      fresh: true,
      ...(companyId !== undefined ? { companyId } : {}),
      ...(platformCompany ? { platformCompany } : {}),
      ...(actor.permissionCeiling !== undefined ? { permissionCeiling: [...actor.permissionCeiling] } : {}),
    });
  }
  catch(error:any) {
    if (error?.code==='INVALID_FINANCE_RECIPIENT') denied('FORBIDDEN',httpStatusOfCode('FORBIDDEN'));
    throw error;
  }
}
