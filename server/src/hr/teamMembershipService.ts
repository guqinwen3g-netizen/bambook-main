import { randomUUID } from 'node:crypto';
import type { PrismaClient, Prisma } from '@prisma/client';
import { OrganizationError } from './organizationService';
import { currentCompanyId } from '../auth/requestCompanyContext';

async function activeTeam(db: any, teamId: string) {
  const companyId = currentCompanyId();
  if (companyId === null || (typeof companyId === 'string' && !companyId.trim())) {
    throw new OrganizationError('当前会话未绑定公司，无法访问小组数据。', 403);
  }
  const team = await db.team.findUnique({ where: { id: teamId }, include: { department: true } });
  if (!team || team.deletedAt != null || team.status !== 'active' || !team.department?.parentId || team.department.status !== 'active')
    throw new OrganizationError('请选择有效部门下的小组。');
  if (companyId && team.department.companyId !== companyId) throw new OrganizationError('小组不属于当前公司。', 404);
  return team;
}
function realAccount(user: any) {
  return user && user.status === 'active' && user.deletedAt == null && !!user.passwordHash
    && !user.metadata?.personnelOnly && !user.metadata?.erased;
}
export async function listTeamMemberCandidates(prisma: PrismaClient, teamId: string) {
  const team = await activeTeam(prisma, teamId);
  const companyId = currentCompanyId();
  const [users, assigned] = await Promise.all([
    prisma.userAccount.findMany({
      where: { ...(companyId ? { companyMembers: { some: { companyId, status: 'active' } } } : { primaryDeptId: team.departmentId }), status: 'active', deletedAt: null },
      select: { id: true, displayName: true, email: true, status: true, deletedAt: true, passwordHash: true, metadata: true },
      orderBy: { displayName: 'asc' },
      take: 2000,
    }),
    prisma.teamMember.findMany({
      where: { ...(companyId ? { teamId } : {}), leftAt: null, team: { deletedAt: null, status: 'active' } },
      select: { userId: true },
      take: 5000,
    }),
  ]);
  const assignedIds = new Set(assigned.map(row => row.userId));
  return users.filter(user => realAccount(user) && !assignedIds.has(user.id)).map(user => ({ id: user.id, displayName: user.displayName, email: user.email }));
}
export async function addExistingTeamMember(prisma: PrismaClient, teamId: string, userId: unknown,
  audit?: (tx: Prisma.TransactionClient, member: any) => Promise<void>,
  authorizeTeam?: (tx: Prisma.TransactionClient, team: { id: string; departmentId: string | null }) => Promise<void>) {
  if (typeof userId !== 'string' || !userId) throw new OrganizationError('请选择已有用户。');
  const companyId = currentCompanyId();
  if (companyId === null || (typeof companyId === 'string' && !companyId.trim())) {
    throw new OrganizationError('当前会话未绑定公司，无法访问小组数据。', 403);
  }
  return prisma.$transaction(async tx => {
    // 固定全局锁序：Company -> Team -> UserAccount，与企业用工/组织调整对齐，防并发解散与重复入组及 AB-BA 死锁。
    if (typeof (tx as any).$queryRaw === 'function') {
      if (companyId) {
        await (tx as any).$queryRaw`SELECT "id" FROM "Company" WHERE "id" = ${companyId}::uuid FOR NO KEY UPDATE`;
      }
      await tx.$queryRaw`SELECT id FROM "Team" WHERE id = ${teamId} FOR SHARE`;
      await tx.$queryRaw`SELECT id FROM "UserAccount" WHERE id = ${userId} FOR NO KEY UPDATE`;
    }
    const team = await activeTeam(tx, teamId);
    if (authorizeTeam) await authorizeTeam(tx, team);
    const user = companyId ? await tx.userAccount.findFirst({where:{id:userId,companyMembers:{some:{companyId,status:'active'}}}}) : await tx.userAccount.findUnique({ where: { id: userId } });
    if (!realAccount(user)) throw new OrganizationError('只能添加已启用且具有登录账号的用户。');
    // R3/R8: company groups may collaborate across departments; job permissions stay unchanged.
    if (!companyId && user!.primaryDeptId !== team.departmentId) throw new OrganizationError('用户所属部门与小组不一致，请先在管理后台调整所属部门。', 409);
    const memberships = await tx.teamMember.findMany({ where: { userId, leftAt: null, team: { deletedAt: null, status: 'active' } } });
    if (!companyId && memberships.some(row => row.teamId !== teamId)) throw new OrganizationError('该用户已分配小组，请先移出原小组。', 409);
    const existing = memberships.find(row => row.teamId === teamId);
    if (existing) return existing;
    const member = await tx.teamMember.upsert({ where: { teamId_userId: { teamId, userId } },
      create: { id: randomUUID(), teamId, userId, role: 'member' }, update: { leftAt: null, joinedAt: new Date(), role: 'member' } });
    if (audit) await audit(tx, member);
    return member;
  });
}
