import { randomUUID } from 'node:crypto';
import type { Department,Prisma,PrismaClient } from '@prisma/client';
import { validateDepartmentBusinessAttributes } from './departmentBusinessAttributes';
import { currentCompanyId, currentPlatformCompanyContext } from '../auth/requestCompanyContext';
import { parseOptionalExpectedUpdatedAt } from '../shared/expectedUpdatedAt';
import { revokeAllSessions } from '../auth/sessionRevocation';
import { invalidateAccountStatusCache } from '../auth/accountStatusGuard';
import { invalidateTeamMembershipCache } from '../teams/teamShareService';

const ORG_MEMBER_REVOKE_CAP = 5000;
const ORG_BATCH_CHUNK = 200;

async function revokeDepartmentUsersInTx(
  tx: Prisma.TransactionClient,
  userIds: Iterable<string>,
  options?: { skipLock?: boolean; companyId?: string | null },
): Promise<string[]> {
  const sorted = [...new Set([...userIds].filter((id): id is string => typeof id === 'string' && id.trim().length > 0))].sort();
  if (!sorted.length) return [];
  if (sorted.length > ORG_MEMBER_REVOKE_CAP) {
    throw new OrganizationError('部门关联账号数量超出单次安全变更上限，请联系管理员分批处理。', 503, 'ORG_MEMBER_CAP_EXCEEDED');
  }
  if (typeof (tx as any).userAccount?.findMany === 'function' && typeof (tx as any).userAccount?.update === 'function') {
    for (let i = 0; i < sorted.length; i += ORG_BATCH_CHUNK) {
      const chunk = sorted.slice(i, i + ORG_BATCH_CHUNK);
      if (!options?.skipLock && typeof (tx as any).$queryRaw === 'function') {
        if (options?.companyId) {
          await (tx as any).$queryRaw`
            SELECT "id" FROM "UserAccount" WHERE "id" = ANY(${chunk}::text[]) AND "deletedAt" IS NULL AND "id" IN (SELECT "userId" FROM "CompanyMember" WHERE "companyId" = ${options.companyId}::uuid) ORDER BY "id" ASC FOR NO KEY UPDATE
          `;
        } else {
          await (tx as any).$queryRaw`
            SELECT "id" FROM "UserAccount" WHERE "id" = ANY(${chunk}::text[]) AND "deletedAt" IS NULL ORDER BY "id" ASC FOR NO KEY UPDATE
          `;
        }
      }
      const accounts = await tx.userAccount.findMany({
        where: { id: { in: chunk } },
        select: { id: true, metadata: true },
        orderBy: { id: 'asc' },
        take: chunk.length,
      });
      const byId = new Map(accounts.map(row => [row.id, row.metadata]));
      for (const uid of chunk) {
        if (!byId.has(uid)) continue;
        await tx.userAccount.update({
          where: { id: uid },
          data: { metadata: revokeAllSessions(byId.get(uid)) as any },
        });
      }
    }
  }
  return sorted;
}

export class OrganizationError extends Error {
  constructor(message: string, public status = 400, public code?: string) { super(message); }
}

type DepartmentWriteOptions={canAssignHead?:boolean;authorizeDepartment?:(tx:Prisma.TransactionClient,current:Department)=>Promise<void>;audit?:(tx:Prisma.TransactionClient,before:Department|null,after:Record<string,unknown>)=>Promise<void>};
type DepartmentInput={name?:string;businessAttributes?:unknown;headId?:unknown;expectedHeadId?:unknown;expectedUpdatedAt?:unknown};
const hasHead=(input:DepartmentInput)=>Object.prototype.hasOwnProperty.call(input,'headId');
function headReference(value:unknown):string|null{
  if(value===null||value==='')return null;
  if(typeof value!=='string'||!value.trim()||value!==value.trim()||value.length>200)throw new OrganizationError('请选择有效负责人。');
  return value;
}
async function checkedHead(
  tx: Prisma.TransactionClient,
  companyId: string | null,
  headId: unknown,
  options?: { skipLock?: boolean },
){
  const rawCompany=currentCompanyId();
  const company=typeof rawCompany==='string'?rawCompany.trim():'';
  if(!company||companyId!==company)throw new OrganizationError('请选择本公司部门。',404);
  const id=headReference(headId);if(!id)return null;
  if(!options?.skipLock && typeof (tx as any).$queryRaw==='function'){
    const locked=await (tx as any).$queryRaw<Array<{id:string}>>`
      SELECT "id" FROM "UserAccount" WHERE "id" = ${id} AND "status" = 'active' AND "deletedAt" IS NULL AND "id" IN (SELECT "userId" FROM "CompanyMember" WHERE "companyId" = ${company}::uuid) FOR NO KEY UPDATE
    `;
    if(Array.isArray(locked)&&locked.length===0)throw new OrganizationError('请选择本公司在职且已启用的负责人。');
  }
  const active=await tx.userAccount.count({where:{id,status:'active',deletedAt:null,companyMembers:{some:{companyId:company,status:'active'}}}});
  if(!active)throw new OrganizationError('请选择本公司在职且已启用的负责人。');
  const profiles=await tx.employeeProfile.findMany({where:{companyId:company,userId:id,deletedAt:null},select:{employmentStatus:true},orderBy:{id:'asc'},take:51});
  if(profiles.length>50)throw new OrganizationError('员工档案数量超出安全上限，请稍后重试。',503,'ORG_MEMBER_CAP_EXCEEDED');
  if(profiles.length&&!profiles.some(p=>p.employmentStatus==='Regular'||p.employmentStatus==='Probation'))throw new OrganizationError('请选择本公司在职且已启用的负责人。');
  return id;
}

async function lockAndAssertCompanyActiveInTx(tx: any, companyId: string | undefined): Promise<void> {
  if (!companyId) return;
  const isPlatformActor = Boolean(currentPlatformCompanyContext()?.companyId === companyId);
  let lockedStatus: string | undefined;
  if (typeof tx.$queryRaw === 'function') {
    const rows = await tx.$queryRaw`SELECT "id", "status" FROM "Company" WHERE "id" = ${companyId}::uuid FOR NO KEY UPDATE`;
    if (Array.isArray(rows) && rows.length > 0 && typeof rows[0]?.status === 'string') {
      lockedStatus = rows[0].status;
    }
  }
  if (isPlatformActor) return;
  if (lockedStatus !== undefined) {
    if (lockedStatus !== 'active') throw new OrganizationError('公司已停用或不存在，无法执行组织架构变更。', 409, 'COMPANY_INACTIVE');
    return;
  }
  if (typeof tx.company?.findUnique === 'function') {
    const companyRow = await tx.company.findUnique({ where: { id: companyId }, select: { status: true } });
    if (!companyRow || (companyRow.status !== undefined && companyRow.status !== 'active')) {
      throw new OrganizationError('公司已停用或不存在，无法执行组织架构变更。', 409, 'COMPANY_INACTIVE');
    }
  }
}
function requireHeadAuthority(input:DepartmentInput,authority:DepartmentWriteOptions){
  if(hasHead(input)&&!authority.canAssignHead)throw new OrganizationError('设置部门负责人需要账号与岗位管理权限。',403);
}

function requireCompanyContext(): string | undefined {
  const companyId = currentCompanyId();
  if (companyId === undefined) return undefined;
  if (typeof companyId !== 'string' || !companyId.trim()) throw new OrganizationError('请选择本公司部门。', 404);
  return companyId.trim();
}
function assertSameCompany(recordCompanyId: string | null | undefined, companyId: string | undefined) {
  if (companyId !== undefined && recordCompanyId !== companyId) {
    throw new OrganizationError('请选择本公司部门。', 404);
  }
}

export async function createOrganizationDepartment(prisma: PrismaClient, input: DepartmentInput&{parentId?:string}, authority:DepartmentWriteOptions={}) {
  requireHeadAuthority(input,authority);
  const name = typeof input.name === 'string' ? input.name.trim() : '';
  if (!name) throw new OrganizationError('请输入部门名称。');
  if (!input.parentId) throw new OrganizationError('当前版本仅支持一个公司，请选择公司新增部门。');
  const created = await prisma.$transaction(async tx => {
    const companyId = requireCompanyContext();
    // 固定全局锁序：Company -> Department -> Team -> JobPosition -> UserAccount -> EmployeeProfile
    await lockAndAssertCompanyActiveInTx(tx, companyId);
    if (typeof (tx as any).$queryRaw === 'function') {
      if (companyId) {
        await (tx as any).$queryRaw`SELECT "id" FROM "Department" WHERE "id" = ${input.parentId} AND "companyId" = ${companyId}::uuid FOR NO KEY UPDATE`;
      } else {
        await (tx as any).$queryRaw`SELECT "id" FROM "Department" WHERE "id" = ${input.parentId} FOR NO KEY UPDATE`;
      }
    }
    const company = await tx.department.findUnique({ where: { id: input.parentId } });
    if (companyId !== undefined && !company) throw new OrganizationError('请选择本公司部门。', 404);
    assertSameCompany(company?.companyId, companyId);
    if (!company || company.parentId || company.status !== 'active') throw new OrganizationError('请选择有效的公司节点。');
    const duplicate = await tx.department.findFirst({ where: { parentId: company.id, name, status: 'active', ...(companyId ? { companyId } : {}) } });
    if (duplicate) throw new OrganizationError('该公司已有同名部门。', 409);
    const attributes = checkedAttributes(input.businessAttributes ?? []);
    const head=hasHead(input)?{headId:await checkedHead(tx,company.companyId,input.headId)}:{};
    const resolvedCompanyId = companyId ?? company.companyId;
    const saved=await tx.department.create({ data: { id: randomUUID(), ...(resolvedCompanyId ? { companyId: resolvedCompanyId } : {}), name, parentId: company.id, status: 'active', metadata: { businessAttributes: attributes },...head } });
    await authority.audit?.(tx,null,saved);return saved;
  });
  if (created.headId) {
    invalidateAccountStatusCache(created.headId);
    invalidateTeamMembershipCache();
  }
  return created;
}

function checkedAttributes(value: unknown) {
  try { return validateDepartmentBusinessAttributes(value); }
  catch { throw new OrganizationError('请选择有效的部门业务属性。'); }
}
export async function updateOrganizationDepartment(prisma: PrismaClient, id: string, input: DepartmentInput, authority:DepartmentWriteOptions={}) {
  requireHeadAuthority(input,authority);
  let revokedUserIds: string[] = [];
  let attrsChanged = false;
  let headChanged = false;
  let appointedHeadId: string | null = null;
  const updated = await prisma.$transaction(async tx => {
    const companyId = requireCompanyContext();
    // 固定全局锁序：Company -> Department -> Team -> JobPosition -> UserAccount -> EmployeeProfile
    await lockAndAssertCompanyActiveInTx(tx, companyId);
    if (typeof (tx as any).$queryRaw === 'function') {
      if (companyId) {
        await (tx as any).$queryRaw`SELECT "id" FROM "Department" WHERE "id" = ${id} AND "companyId" = ${companyId}::uuid FOR NO KEY UPDATE`;
      } else {
        await (tx as any).$queryRaw`SELECT "id" FROM "Department" WHERE "id" = ${id} FOR NO KEY UPDATE`;
      }
    }
    const current = await tx.department.findUnique({ where: { id } });
    if (companyId !== undefined && !current) throw new OrganizationError('请选择本公司部门。', 404);
    assertSameCompany(current?.companyId, companyId);
    if (!current?.parentId || current.status !== 'active') throw new OrganizationError('请选择有效部门。');
    if (authority.authorizeDepartment) await authority.authorizeDepartment(tx, current);
    const name = typeof input.name === 'string' ? input.name.trim() : current.name;
    if (!name) throw new OrganizationError('请输入部门名称。');
    if (await tx.department.findFirst({ where: { parentId: current.parentId, name, status: 'active', id: { not: id }, ...(companyId ? { companyId } : {}) } })) throw new OrganizationError('该公司已有同名部门。', 409);
    const metadata = current.metadata && typeof current.metadata === 'object' && !Array.isArray(current.metadata) ? current.metadata : {};
    let requestedHeadId: string | null | undefined = undefined;
    if(hasHead(input)){
      if(input.expectedHeadId===undefined)throw new OrganizationError('请重新打开部门后设置负责人。',409);
      const expected=headReference(input.expectedHeadId);
      if((current.headId??null)!==expected)throw new OrganizationError('部门负责人已更新，请重新打开后核对。',409);
      const rawCompany=currentCompanyId();
      const company=typeof rawCompany==='string'?rawCompany.trim():'';
      if(!company||current.companyId!==company)throw new OrganizationError('请选择本公司部门。',404);
      requestedHeadId = headReference(input.headId);
    }
    const version=typeof input.expectedUpdatedAt==='string'?new Date(input.expectedUpdatedAt):null;
    if(!version||!Number.isFinite(version.getTime()))throw new OrganizationError('部门资料不可用，请重新打开后核对。',409);
    if(current.updatedAt.getTime()!==version.getTime())throw new OrganizationError('部门资料已更新，请重新打开后核对。',409);
    const nextAttributes = checkedAttributes(input.businessAttributes??(metadata as any).businessAttributes??[]);
    const prevAttrSet = [...new Set(Array.isArray((metadata as any).businessAttributes) ? (metadata as any).businessAttributes.map(String) : [])].sort();
    const nextAttrSet = [...new Set(nextAttributes.map(String))].sort();
    attrsChanged = prevAttrSet.length !== nextAttrSet.length || prevAttrSet.some((v, idx) => v !== nextAttrSet[idx]);

    const revokeCandidates = new Set<string>();
    if (hasHead(input) && current.headId && current.headId !== requestedHeadId) {
      revokeCandidates.add(current.headId);
    }
    if (attrsChanged) {
      if (current.headId) revokeCandidates.add(current.headId);
      if (requestedHeadId) revokeCandidates.add(requestedHeadId);
      if (typeof (tx as any).userAccount?.findMany === 'function') {
        const deptAccounts = await tx.userAccount.findMany({
          where: {
            primaryDeptId: id,
            deletedAt: null,
            ...(companyId ? { companyMembers: { some: { companyId, status: 'active' } } } : {}),
          },
          select: { id: true },
          orderBy: { id: 'asc' },
          take: ORG_MEMBER_REVOKE_CAP + 1,
        });
        if (Array.isArray(deptAccounts)) {
          if (deptAccounts.length > ORG_MEMBER_REVOKE_CAP) {
            throw new OrganizationError('部门关联账号数量超出单次安全变更上限，请联系管理员分批处理。', 503, 'ORG_MEMBER_CAP_EXCEEDED');
          }
          for (const row of deptAccounts) if (row?.id) revokeCandidates.add(row.id);
        }
      }
      if (typeof (tx as any).userRole?.findMany === 'function') {
        const deptRoles = await tx.userRole.findMany({
          where: { departmentId: id, ...(companyId ? { role: { companyId } } : {}) },
          select: { userId: true },
          orderBy: { id: 'asc' },
          take: ORG_MEMBER_REVOKE_CAP + 1,
        });
        if (Array.isArray(deptRoles)) {
          if (deptRoles.length > ORG_MEMBER_REVOKE_CAP) {
            throw new OrganizationError('部门关联岗位成员数量超出单次安全变更上限，请联系管理员分批处理。', 503, 'ORG_MEMBER_CAP_EXCEEDED');
          }
          for (const row of deptRoles) if (row?.userId) revokeCandidates.add(row.userId);
        }
      }
      if (typeof (tx as any).employeeProfile?.findMany === 'function') {
        const deptEmployees = await tx.employeeProfile.findMany({
          where: { position: { departmentId: id }, deletedAt: null, ...(companyId ? { companyId } : {}) },
          select: { userId: true },
          orderBy: { id: 'asc' },
          take: ORG_MEMBER_REVOKE_CAP + 1,
        });
        if (Array.isArray(deptEmployees)) {
          if (deptEmployees.length > ORG_MEMBER_REVOKE_CAP) {
            throw new OrganizationError('部门关联员工数量超出单次安全变更上限，请联系管理员分批处理。', 503, 'ORG_MEMBER_CAP_EXCEEDED');
          }
          for (const row of deptEmployees) if (row?.userId) revokeCandidates.add(row.userId);
        }
      }
    }
    const allUserIdsToLock = [
      ...new Set([
        ...(requestedHeadId ? [requestedHeadId] : []),
        ...revokeCandidates,
      ].filter((uid): uid is string => typeof uid === 'string' && uid.trim().length > 0)),
    ].sort();
    if (allUserIdsToLock.length > ORG_MEMBER_REVOKE_CAP) {
      throw new OrganizationError('部门关联账号数量超出单次安全变更上限，请联系管理员分批处理。', 503, 'ORG_MEMBER_CAP_EXCEEDED');
    }
    if (allUserIdsToLock.length > 0 && typeof (tx as any).$queryRaw === 'function') {
      for (let i = 0; i < allUserIdsToLock.length; i += ORG_BATCH_CHUNK) {
        const chunk = allUserIdsToLock.slice(i, i + ORG_BATCH_CHUNK);
        if (companyId) {
          await (tx as any).$queryRaw`
            SELECT "id" FROM "UserAccount" WHERE "id" = ANY(${chunk}::text[]) AND "deletedAt" IS NULL AND "id" IN (SELECT "userId" FROM "CompanyMember" WHERE "companyId" = ${companyId}::uuid) ORDER BY "id" ASC FOR NO KEY UPDATE
          `;
        } else {
          await (tx as any).$queryRaw`
            SELECT "id" FROM "UserAccount" WHERE "id" = ANY(${chunk}::text[]) AND "deletedAt" IS NULL ORDER BY "id" ASC FOR NO KEY UPDATE
          `;
        }
      }
    }

    let head:{}|{headId:string|null}={};
    let nextHeadId: string | null | undefined = undefined;
    if(hasHead(input)){
      nextHeadId = await checkedHead(tx,current.companyId,input.headId,{skipLock:true});
      head={headId:nextHeadId};
      if ((current.headId ?? null) !== nextHeadId) {
        headChanged = true;
        appointedHeadId = nextHeadId;
      }
    }
    // Every field belongs to the same checked editor snapshot. Advance even within one millisecond.
    const data={name,metadata:{...metadata,businessAttributes:nextAttributes},...head,updatedAt:new Date(Math.max(Date.now(),version.getTime()+1))};
    const changed=await tx.department.updateMany({where:{id,status:'active',...(companyId ? { companyId } : {}),updatedAt:version,...(hasHead(input)?{headId:headReference(input.expectedHeadId)}:{})},data});
    if(changed.count!==1)throw new OrganizationError('部门资料已更新，请重新打开后核对。',409);
    if (revokeCandidates.size > 0) {
      revokedUserIds = await revokeDepartmentUsersInTx(tx, revokeCandidates, { skipLock: true, companyId });
    }
    const saved=await tx.department.findUniqueOrThrow({where:{id}});await authority.audit?.(tx,current,saved);return saved;
  });
  const cacheInvalidated = new Set(revokedUserIds);
  if (headChanged && appointedHeadId) cacheInvalidated.add(appointedHeadId);
  for (const uid of cacheInvalidated) invalidateAccountStatusCache(uid);
  if (attrsChanged || headChanged || revokedUserIds.length > 0) invalidateTeamMembershipCache();
  return updated;
}
async function countDepartmentResources(tx: Prisma.TransactionClient, id: string, companyId: string | undefined) {
  const [teams, people, positions] = await Promise.all([
    tx.team.count({ where: { departmentId: id, deletedAt: null, ...(companyId ? { department: { companyId } } : {}) } }),
    companyId
      ? tx.userAccount.count({
          where: {
            deletedAt: null,
            OR: [
              { roles: { some: { departmentId: id, role: { companyId } } } },
              { primaryDeptId: id, primaryDepartment: { companyId }, roles: { none: { role: { companyId } } } },
            ],
          },
        })
      : tx.userAccount.count({ where: { primaryDeptId: id, deletedAt: null } }),
    tx.jobPosition.count({ where: { departmentId: id, deletedAt: null, ...(companyId ? { department: { companyId } } : {}) } }),
  ]);
  return { teams, people, positions };
}
export async function retireOrganizationDepartment(prisma: PrismaClient, id: string, input: { targetDepartmentId?: string; expectedUpdatedAt?: unknown },options:DepartmentWriteOptions={}) {
  const parsedVersion = parseOptionalExpectedUpdatedAt(input?.expectedUpdatedAt);
  if (!parsedVersion.ok) throw new OrganizationError('expectedUpdatedAt 格式不正确。', 400, 'INVALID_INPUT');
  const expectedDate = parsedVersion.date;
  let revokedUserIds: string[] = [];
  const outcome = await prisma.$transaction(async tx => {
    const companyId = requireCompanyContext();
    // 固定全局锁序：Company -> Department (FOR UPDATE 阻断并发外键 FOR KEY SHARE 写入) -> Team -> JobPosition -> UserAccount
    await lockAndAssertCompanyActiveInTx(tx, companyId);
    if (typeof (tx as any).$queryRaw === 'function') {
      const targetLockId = typeof input.targetDepartmentId === 'string' && input.targetDepartmentId.trim() && input.targetDepartmentId !== id
        ? input.targetDepartmentId
        : null;
      const deptLockIds = targetLockId ? [id, targetLockId].sort() : [id];
      if (companyId) {
        await (tx as any).$queryRaw`
          SELECT "id" FROM "Department" WHERE "id" = ANY(${deptLockIds}::text[]) AND "companyId" = ${companyId}::uuid ORDER BY "id" ASC FOR UPDATE
        `;
      } else {
        await (tx as any).$queryRaw`
          SELECT "id" FROM "Department" WHERE "id" = ANY(${deptLockIds}::text[]) ORDER BY "id" ASC FOR UPDATE
        `;
      }
    }
    const current = await tx.department.findUnique({ where: { id } });
    if (companyId !== undefined && !current) throw new OrganizationError('请选择本公司部门。', 404);
    assertSameCompany(current?.companyId, companyId);
    if (!current?.parentId || current.status !== 'active') throw new OrganizationError('请选择有效部门。');
    if (options.authorizeDepartment) await options.authorizeDepartment(tx, current);
    if (expectedDate !== undefined) {
      if (!(current.updatedAt instanceof Date) || !Number.isFinite(current.updatedAt.getTime()) || current.updatedAt.getTime() !== expectedDate.getTime()) {
        throw new OrganizationError('部门资料已更新，请重新打开后核对。', 409, 'ORG_VERSION_CONFLICT');
      }
    }
    const affectedUserIds = new Set<string>();
    let usersLocked = false;
    if (current.headId) affectedUserIds.add(current.headId);
    const { teams, people, positions } = await countDepartmentResources(tx, id, companyId);
    if (teams || people || positions) {
      const target = input.targetDepartmentId ? await tx.department.findUnique({ where: { id: input.targetDepartmentId } }) : null;
      const sameCompany = companyId
        ? target?.companyId === companyId && !!target?.parentId
        : target?.parentId === current.parentId && target?.companyId === current.companyId;
      if (!target || target.id === id || !sameCompany || target.status !== 'active') throw new OrganizationError(`该部门有 ${teams} 个小组、${people} 名人员、${positions} 个岗位，请选择承接部门。`, 409);
      // 迁移子表前按确定性字典序锁定/校验源部门与承接部门，避免 A→B vs B→A 死锁及 A→B vs B 裁撤竞态损坏数据。
      const orderedIds = [id, target.id].sort();
      for (const lockedId of orderedIds) {
        const res = lockedId === id
          ? await tx.department.updateMany({
              where: { id, status: 'active', ...(companyId ? { companyId } : {}), ...(expectedDate ? { updatedAt: expectedDate } : {}) },
              data: { status: 'inactive', headId: null },
            })
          : await tx.department.updateMany({
              where: { id: target.id, status: 'active', ...(companyId ? { companyId } : {}) },
              data: { updatedAt: target.updatedAt },
            });
        if (res.count !== 1) {
          if (lockedId === id && expectedDate) {
            const latest = await tx.department.findUnique({ where: { id }, select: { id: true, status: true, companyId: true } });
            if (companyId !== undefined && (!latest || latest.companyId !== companyId)) {
              throw new OrganizationError('请选择本公司部门。', 404);
            }
            if (latest && latest.status === 'active') {
              throw new OrganizationError('部门资料已更新，请重新打开后核对。', 409, 'ORG_VERSION_CONFLICT');
            }
          }
          throw new OrganizationError(
            lockedId === id ? '部门状态已变更，请刷新后重试。' : '承接部门状态已变更，请重新选择后重试。',
            409,
            'ORG_STATUS_CONFLICT',
          );
        }
      }
      await tx.team.updateMany({ where: { departmentId: id, deletedAt: null, ...(companyId ? { department: { companyId } } : {}) }, data: { departmentId: target.id } });
      await tx.jobPosition.updateMany({ where: { departmentId: id, deletedAt: null, ...(companyId ? { department: { companyId } } : {}) }, data: { departmentId: target.id } });
      if (companyId) {
        const movedRoles = await tx.userRole.findMany({
          where: { departmentId: id, role: { companyId } },
          select: { userId: true },
          orderBy: { id: 'asc' },
          take: ORG_MEMBER_REVOKE_CAP + 1,
        });
        if (movedRoles.length > ORG_MEMBER_REVOKE_CAP) {
          throw new OrganizationError('部门迁移岗位成员数量超出单次安全变更上限，请联系管理员分批处理。', 503, 'ORG_MEMBER_CAP_EXCEEDED');
        }
        const movedUserIds = [...new Set(movedRoles.map(row => row.userId))].sort();
        for (const uid of movedUserIds) affectedUserIds.add(uid);
        if (typeof (tx as any).userAccount?.findMany === 'function') {
          const primaryOnly = await tx.userAccount.findMany({
            where: { deletedAt: null, primaryDeptId: id, primaryDepartment: { companyId }, roles: { none: { role: { companyId } } } },
            select: { id: true },
            orderBy: { id: 'asc' },
            take: ORG_MEMBER_REVOKE_CAP + 1,
          });
          if (primaryOnly.length > ORG_MEMBER_REVOKE_CAP) {
            throw new OrganizationError('部门迁移账号数量超出单次安全变更上限，请联系管理员分批处理。', 503, 'ORG_MEMBER_CAP_EXCEEDED');
          }
          for (const row of primaryOnly) affectedUserIds.add(row.id);
        }
        const sortedUserIds = [...affectedUserIds].sort();
        if (sortedUserIds.length > ORG_MEMBER_REVOKE_CAP) {
          throw new OrganizationError('部门迁移关联账号数量超出单次安全变更上限，请联系管理员分批处理。', 503, 'ORG_MEMBER_CAP_EXCEEDED');
        }
        if (sortedUserIds.length > 0 && typeof (tx as any).$queryRaw === 'function') {
          for (let i = 0; i < sortedUserIds.length; i += ORG_BATCH_CHUNK) {
            const chunk = sortedUserIds.slice(i, i + ORG_BATCH_CHUNK);
            await (tx as any).$queryRaw`
              SELECT "id" FROM "UserAccount" WHERE "id" = ANY(${chunk}::text[]) AND "deletedAt" IS NULL AND "id" IN (SELECT "userId" FROM "CompanyMember" WHERE "companyId" = ${companyId}::uuid) ORDER BY "id" ASC FOR NO KEY UPDATE
            `;
          }
          usersLocked = true;
        }
        await tx.userRole.updateMany({ where: { departmentId: id, role: { companyId } }, data: { departmentId: target.id } });
        // 部门撤并迁移后同步吊销被迁移人员的原主单审批授权，避免跨业务板块残留显式审批资格。
        if (movedUserIds.length && typeof (tx as any).orderApprovalAuthority?.updateMany === 'function') {
          for (let i = 0; i < movedUserIds.length; i += ORG_BATCH_CHUNK) {
            const chunk = movedUserIds.slice(i, i + ORG_BATCH_CHUNK);
            await (tx as any).orderApprovalAuthority.updateMany({
              where: { companyId, userId: { in: chunk }, active: true },
              data: { active: false },
            });
          }
        }
        // 同步更新单公司账号（及 primaryDeptId 为空或归属本公司账号）的 primaryDeptId；保护多公司账号的他司 primaryDeptId。
        if (movedUserIds.length <= ORG_BATCH_CHUNK) {
          const primaryDeptTargets: Prisma.UserAccountWhereInput[] = [
            { primaryDeptId: id, primaryDepartment: { companyId }, roles: { none: { role: { companyId } } } },
          ];
          if (movedUserIds.length) {
            primaryDeptTargets.push(
              { id: { in: movedUserIds }, primaryDeptId: null },
              { id: { in: movedUserIds }, primaryDepartment: { companyId } },
            );
          }
          await tx.userAccount.updateMany({
            where: { deletedAt: null, OR: primaryDeptTargets },
            data: { primaryDeptId: target.id },
          });
        } else {
          await tx.userAccount.updateMany({
            where: { deletedAt: null, primaryDeptId: id, primaryDepartment: { companyId }, roles: { none: { role: { companyId } } } },
            data: { primaryDeptId: target.id },
          });
          for (let i = 0; i < movedUserIds.length; i += ORG_BATCH_CHUNK) {
            const chunk = movedUserIds.slice(i, i + ORG_BATCH_CHUNK);
            await tx.userAccount.updateMany({
              where: {
                deletedAt: null,
                OR: [
                  { id: { in: chunk }, primaryDeptId: null },
                  { id: { in: chunk }, primaryDepartment: { companyId } },
                ],
              },
              data: { primaryDeptId: target.id },
            });
          }
        }
      } else {
        if (typeof (tx as any).userAccount?.findMany === 'function') {
          const movedPrimary = await tx.userAccount.findMany({
            where: { primaryDeptId: id, deletedAt: null },
            select: { id: true },
            orderBy: { id: 'asc' },
            take: ORG_MEMBER_REVOKE_CAP + 1,
          });
          if (movedPrimary.length > ORG_MEMBER_REVOKE_CAP) {
            throw new OrganizationError('部门迁移账号数量超出单次安全变更上限，请联系管理员分批处理。', 503, 'ORG_MEMBER_CAP_EXCEEDED');
          }
          for (const row of movedPrimary) affectedUserIds.add(row.id);
        }
        const sortedUserIds = [...affectedUserIds].sort();
        if (sortedUserIds.length > ORG_MEMBER_REVOKE_CAP) {
          throw new OrganizationError('部门迁移关联账号数量超出单次安全变更上限，请联系管理员分批处理。', 503, 'ORG_MEMBER_CAP_EXCEEDED');
        }
        if (sortedUserIds.length > 0 && typeof (tx as any).$queryRaw === 'function') {
          for (let i = 0; i < sortedUserIds.length; i += ORG_BATCH_CHUNK) {
            const chunk = sortedUserIds.slice(i, i + ORG_BATCH_CHUNK);
            await (tx as any).$queryRaw`
              SELECT "id" FROM "UserAccount" WHERE "id" = ANY(${chunk}::text[]) AND "deletedAt" IS NULL ORDER BY "id" ASC FOR NO KEY UPDATE
            `;
          }
          usersLocked = true;
        }
        await tx.userAccount.updateMany({ where: { primaryDeptId: id, deletedAt: null }, data: { primaryDeptId: target.id } });
      }
    } else {
      const retired = await tx.department.updateMany({
        where: { id, status: 'active', ...(companyId ? { companyId } : {}), ...(expectedDate ? { updatedAt: expectedDate } : {}) },
        data: { status: 'inactive', headId: null },
      });
      if (retired.count !== 1) {
        if (expectedDate) {
          const latest = await tx.department.findUnique({ where: { id }, select: { id: true, status: true, companyId: true } });
          if (companyId !== undefined && (!latest || latest.companyId !== companyId)) {
            throw new OrganizationError('请选择本公司部门。', 404);
          }
          if (latest && latest.status === 'active') {
            throw new OrganizationError('部门资料已更新，请重新打开后核对。', 409, 'ORG_VERSION_CONFLICT');
          }
        }
        throw new OrganizationError('部门状态已变更，请刷新后重试。', 409, 'ORG_STATUS_CONFLICT');
      }
      // 持有行写锁后二次复核，防并发向空部门迁入/新建小组、人员或岗位后被直接裁撤。
      const after = await countDepartmentResources(tx, id, companyId);
      if (after.teams || after.people || after.positions) {
        throw new OrganizationError(`该部门有 ${after.teams} 个小组、${after.people} 名人员、${after.positions} 个岗位，请选择承接部门。`, 409);
      }
    }
    if (affectedUserIds.size) {
      revokedUserIds = await revokeDepartmentUsersInTx(tx, affectedUserIds, { skipLock: usersLocked, companyId });
    }
    const result={ retired: true, transferred: { teams, people, positions }, targetDepartmentId: input.targetDepartmentId || null };
    await options.audit?.(tx,current,result);return result;
  });
  for (const uid of revokedUserIds) invalidateAccountStatusCache(uid);
  invalidateTeamMembershipCache();
  return outcome;
}
