import type { Prisma } from '@prisma/client';
import type { TokenPayload } from '../auth/service';
import type { MistState, MistWorkspaceMember } from '../shared/mistWorkspace';
import { hasScope } from '../auth/permissionService';
import { fail } from './errors';
import { getDataScopeRule, SYSTEM_ROLE_IDS } from '../_shared/rolePermissionMatrix';
import type { MistDataScope } from '../shared/mistDataScope';
import { memberGroups } from '../shared/mistAccounts';
import { currentCompanyId } from '../auth/requestCompanyContext';

/**
 * 一家公司 = 一个业务库（公司-部门-小组与数据范围 R1/R2）。
 * 公司库没有个人空间、没有切换、没有回收站；进入资格只看当前公司的在职成员身份（由 freshMistAuthority 校验），
 * 不再看库所有者或 memberIds 授权名单。本机演示模式（mistLocal）维持原有个人空间行为。
 */
export const localMode = (actor: TokenPayload) => (actor as any).mistLocal === true && process.env.MIST_LOCAL_WORKSPACE === '1' && process.env.NODE_ENV !== 'production';
export const companyLibrary = (actor: TokenPayload) => !!actor.companyId && !localMode(actor);
export const companyRow = (row: { companyId?: string | null }) => !!row.companyId;
export const companySlug = (companyId: string) => `company@${companyId}`;
/** 公司库的公司设置、业务组划分等无业务权限点的维护动作：须有公司用户管理权限（管理员 / 老板），不看是否为库创建人。 */
export const COMPANY_MAINTAIN_SCOPE = 'users:write';
/** 业务线主管：现有主管权限（团队视角、督办、客户交接）。 */
export const LINE_SUPERVISOR_SCOPE = 'relations:admin';
export const canMaintainCompany = (actor: TokenPayload) => hasScope(actor, COMPANY_MAINTAIN_SCOPE as any);
export function singleLibrary(): never { fail('COMPANY_SINGLE_LIBRARY', '一家公司只有一个业务库：不能另建、移入回收站或单独授权成员；成员随公司在职身份自动进入', 409); }

export type CompanyRosterEntry = { userId: string; name: string; joinedAt: string };
/** 当前公司在职成员名册（公司成员 active 且账号 active、未删除）。缺少公司成员表的隔离适配器失败关闭为空名册。 */
const COMPANY_ROSTER_CAP = 2000;
const COMPANY_TEAMS_CAP = 2000;
const COMPANY_DEPTS_CAP = 2000;
const COMPANY_TEAM_MEMBERS_CAP = 500;
const COMPANY_SCOPE_USERS_CAP = 2000;
const COMPANY_SCOPE_CHUNK = 200;

export async function companyRoster(db: any, companyId: string): Promise<CompanyRosterEntry[]> {
  if (typeof db.companyMember?.findMany !== 'function') return [];
  const rows: any[] = await db.companyMember.findMany({
    where: { companyId, status: 'active', user: { status: 'active', deletedAt: null } },
    select: { userId: true, joinedAt: true, createdAt: true, user: { select: { displayName: true } } },
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    take: COMPANY_ROSTER_CAP + 1,
  });
  if (rows.length > COMPANY_ROSTER_CAP) {
    fail('AUTHORIZATION_UNAVAILABLE', '公司在职成员名册数量超出安全上限，请联系管理员核对', 503);
  }
  return rows.map(row => ({ userId: row.userId, name: row.user?.displayName || row.userId, joinedAt: new Date(row.joinedAt ?? row.createdAt ?? 0).toISOString() }));
}
/**
 * 把公司名册覆盖到本次读取的库状态上（只在内存中）：成员目录、负责人选择、审批候选都以公司在职成员为准，
 * 已离职的库创建人不再出现。历史 memberIds/members 授权名单在公司库中不再生效。
 */
/** 首次进入时自动建立的公司库曾用的占位名。 */
export const DEFAULT_LIBRARY_NAME = '公司业务';
/** 名册之外，仍是占位名的公司库按公司注册名称显示；租户下次保存时随设置自然落库，不另做批量改写。 */
export async function applyCompanyRoster(db: any, row: { name: string; state: MistState }, companyId: string) {
  applyRoster(row.state, await companyRoster(db, companyId));
  if (row.name !== DEFAULT_LIBRARY_NAME || typeof db.company?.findFirst !== 'function') return;
  const company = await db.company.findFirst({ where: { id: companyId }, select: { name: true } });
  const name = typeof company?.name === 'string' ? company.name.trim().slice(0, 120) : '';
  if (!name) return;
  row.name = name;
  if (row.state.settings?.workspaceName === DEFAULT_LIBRARY_NAME) row.state.settings.workspaceName = name;
}
export function applyRoster(state: MistState, roster: CompanyRosterEntry[]) {
  state.memberIds = roster.map(entry => entry.userId);
  state.members = roster.map((entry): MistWorkspaceMember => ({ userId: entry.userId, name: entry.name, addedBy: 'company', addedByName: '公司成员', addedAt: entry.joinedAt }));
}

/** 本公司在用的人事小组（小组经部门归属公司）；非公司库（本机演示）没有人事小组。 */
export async function companyTeams(db: any, companyId: string | null | undefined): Promise<Array<{ id: string; name: string; departmentId?: string | null }>> {
  if (!companyId || typeof db.team?.findMany !== 'function') return [];
  const rows: any[] = await db.team.findMany({ where: { deletedAt: null, status: 'active', department: { companyId } }, select: { id: true, name: true, departmentId: true }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }], take: COMPANY_TEAMS_CAP + 1 });
  if (rows.length > COMPANY_TEAMS_CAP) {
    fail('AUTHORIZATION_UNAVAILABLE', '公司人事小组数量超出安全上限，请联系管理员核对', 503);
  }
  return rows.map(row => ({ id: row.id, name: row.name, ...(row.departmentId !== undefined ? { departmentId: row.departmentId } : {}) }));
}

function roleTokenForActorCompany(raw: unknown, actorCompanyId: string): string {
  if (typeof raw !== 'string') return '';
  const trimmed = raw.trim();
  if (!trimmed) return '';
  const at = trimmed.indexOf('@');
  if (at >= 0) {
    const code = trimmed.slice(0, at);
    const suffix = trimmed.slice(at + 1);
    return actorCompanyId && suffix === actorCompanyId ? code : '';
  }
  return trimmed;
}

export function isGlobalOrgAdmin(actor: TokenPayload): boolean {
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
  if (roleTokens.some(role => {
    const code = roleTokenForActorCompany(role, actorCompanyId);
    return code === 'owner' || code === 'admin' || code === SYSTEM_ROLE_IDS.SUPER_ADMIN || code === SYSTEM_ROLE_IDS.ADMIN;
  })) return true;
  return hasScope(actor, 'users:admin' as any) || (!Array.isArray(ceiling) && Boolean(actor.permissions?.includes('*')));
}

export async function managedDepartmentIds(db: any, companyId: string, actor: TokenPayload): Promise<Set<string>> {
  const allowed = new Set(
    (actor.departmentIds ?? []).filter(
      (d): d is string => typeof d === 'string' && d.trim().length > 0 && d.trim() !== 'company',
    ),
  );
  if (typeof db.department?.findMany !== 'function') return allowed;
  const rows: Array<{ id: string; parentId: string | null; headId?: string | null }> = await db.department.findMany({
    where: { companyId, status: 'active' },
    select: { id: true, parentId: true, headId: true },
    orderBy: { id: 'asc' },
    take: COMPANY_DEPTS_CAP + 1,
  });
  if (rows.length > COMPANY_DEPTS_CAP) {
    fail('AUTHORIZATION_UNAVAILABLE', '公司部门数量超出安全上限，请联系管理员核对', 503);
  }
  for (const d of rows) {
    if (d.headId && d.headId === actor.userId) allowed.add(d.id);
  }
  if (allowed.size === 0) return allowed;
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
}

export async function scopedCompanyTeams(
  db: any,
  companyId: string | null | undefined,
  actor: TokenPayload,
  dataScope?: MistDataScope,
): Promise<{ all: Array<{ id: string; name: string }>; allowed: Array<{ id: string; name: string }> }> {
  const rows = await companyTeams(db, companyId);
  const all = rows.map(({ id, name }) => ({ id, name }));
  if (!companyId || !dataScope || isGlobalOrgAdmin(actor)) {
    return { all, allowed: all };
  }
  const allowedDepts = await managedDepartmentIds(db, companyId, actor);
  const allowed = rows
    .filter(row => Boolean(row.departmentId && allowedDepts.has(row.departmentId)))
    .map(({ id, name }) => ({ id, name }));
  return { all, allowed };
}

/** Own active groups only; used for view metadata even by company-wide roles. */
export async function companyTeamIds(db: any, companyId: string, userId: string): Promise<string[]> {
  if (typeof db.teamMember?.findMany !== 'function') return [];
  const rows = await db.teamMember.findMany({ where: { userId, leftAt: null, team: { deletedAt: null, status: 'active', department: { companyId } } }, select: { teamId: true }, orderBy: [{ teamId: 'asc' }, { id: 'asc' }], take: COMPANY_TEAM_MEMBERS_CAP + 1 });
  if (rows.length > COMPANY_TEAM_MEMBERS_CAP) {
    fail('AUTHORIZATION_UNAVAILABLE', '成员所属小组数量超出安全上限，请联系管理员核对', 503);
  }
  return rows.map((row: {teamId: string}) => row.teamId);
}

/**
 * 岗位为全公司范围：超级管理员 / 老板，或任一岗位在业务数据上为全公司（管理员、财务、QC、后勤，见 DEFAULT_DATA_SCOPE_BY_ROLE）。
 * 业务员、业务主管与自定义岗位按行级范围（本人 ∪ 部门领导所辖 ∪ 小组）裁剪。
 */
export function companyWideActor(actor: TokenPayload) {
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
  if (actor.globalBusinessScope === true) return true;
  if ((actor.roles ?? []).some(role => {
    const code = roleTokenForActorCompany(role, actorCompanyId);
    return code === 'owner' || code === SYSTEM_ROLE_IDS.SUPER_ADMIN;
  })) return true;
  return (actor.roleIds ?? []).some(id => {
    const code = roleTokenForActorCompany(id, actorCompanyId);
    return Boolean(code) && getDataScopeRule(code, 'orders').kind === 'all';
  });
}
/**
 * 受限账号的行级范围：本人 + 作为部门负责人所辖部门（含下级部门）的在职成员；本人所在的在用小组。
 * 返回 undefined 表示不裁剪（非公司库、本机演示、全公司岗位）。查询失败按异常抛出，不放宽。
 */
export async function companyDataScope(db: any, row: { companyId?: string | null; state: MistState }, actor: TokenPayload): Promise<MistDataScope | undefined> {
  if (!row.companyId || localMode(actor) || companyWideActor(actor)) return undefined;
  const companyId = row.companyId, userIds = new Set([actor.userId]), teamIds: string[] = [];
  teamIds.push(...await companyTeamIds(db, companyId, actor.userId));
  if (typeof db.department?.findMany === 'function') {
    const departments: Array<{ id: string; parentId: string | null; headId: string | null }> = await db.department.findMany({ where: { companyId, status: 'active' }, select: { id: true, parentId: true, headId: true }, orderBy: { id: 'asc' }, take: COMPANY_DEPTS_CAP + 1 });
    if (departments.length > COMPANY_DEPTS_CAP) {
      fail('AUTHORIZATION_UNAVAILABLE', '公司部门数量超出安全上限，请联系管理员核对', 503);
    }
    const led = new Set(departments.filter(d => d.headId === actor.userId).map(d => d.id));
    for (let grew = true; grew;) { grew = false; for (const d of departments) if (d.parentId && led.has(d.parentId) && !led.has(d.id)) { led.add(d.id); grew = true; } }
    if (led.size && typeof db.userAccount?.findMany === 'function') {
      const roster = new Set(Array.isArray(row.state.memberIds) ? row.state.memberIds : []);
      const ledIds = [...led];
      let fetchedUsers = 0;
      for (let i = 0; i < ledIds.length; i += COMPANY_SCOPE_CHUNK) {
        const chunk = ledIds.slice(i, i + COMPANY_SCOPE_CHUNK);
        const remaining = COMPANY_SCOPE_USERS_CAP - fetchedUsers;
        // 公司租户下任职部门以本公司 UserRole.departmentId 为唯一真源；
        // 仅当账号在本公司尚无任何 UserRole 记录时才保守回退 primaryDeptId（且仍须限定该部门归属本公司）。
        const where: Prisma.UserAccountWhereInput = {
          OR: [
            { primaryDeptId: { in: chunk }, primaryDepartment: { companyId }, roles: { none: { role: { companyId } } } },
            { roles: { some: { departmentId: { in: chunk }, role: { companyId } } } },
          ],
        };
        const users = await db.userAccount.findMany({ where, select: { id: true }, orderBy: { id: 'asc' }, take: remaining + 1 });
        fetchedUsers += users.length;
        if (fetchedUsers > COMPANY_SCOPE_USERS_CAP) {
          fail('AUTHORIZATION_UNAVAILABLE', '所辖部门成员数量超出安全上限，请联系管理员核对', 503);
        }
        for (const user of users) if (roster.has(user.id)) userIds.add(user.id);
      }
    }
  }
  // 业务线主管（R7，P4）：持主管权限且设置了管理业务线者，本线全部业务可见；
  // 须与实时部门业务属性（actor.businessAttributes）取交集，避免调离业务线后残余 memberGroups 越权读取旧线数据。
  const rawLines = hasScope(actor, LINE_SUPERVISOR_SCOPE as any) ? memberGroups(row.state, actor.userId) : [];
  const lines = rawLines.length && actor.globalBusinessScope !== true && Array.isArray(actor.businessAttributes)
    ? rawLines.filter(line => actor.businessAttributes!.includes(`${line}_business`))
    : rawLines;
  let managedTeamIds: string[] | undefined;
  if (hasScope(actor, 'hr:write' as any) && !isGlobalOrgAdmin(actor)) {
    const allowedDepts = await managedDepartmentIds(db, companyId, actor);
    const teams = await companyTeams(db, companyId);
    managedTeamIds = teams
      .filter(team => Boolean(team.departmentId && allowedDepts.has(team.departmentId)))
      .map(team => team.id);
  }
  return {
    actorId: actor.userId,
    userIds: [...userIds],
    teamIds,
    ...(managedTeamIds !== undefined ? { managedTeamIds } : {}),
    ...(lines.length ? { lines } : {}),
  };
}
