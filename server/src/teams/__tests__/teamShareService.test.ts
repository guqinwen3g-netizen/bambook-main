/**
 * teamShareService 单测 — DR-042 小组数据共享
 * 设计真源：docs/design/03-业务规则/小组与业务数据共享.md（v2）§11 验收用例
 * 覆盖：授权幂等（T-12）/ 撤销复活（T-13）/ 解散事务（T-04/T-05）/
 *       双重门禁（T-22/T-23/T-24）/ 软删实体不可授权（T-14）/ 访问档位（§6.2）
 */
import { describe, expect, it, vi, beforeEach } from 'vitest';

// ── mock 依赖 ──
vi.mock('../../auth/permissionService', () => ({
  createPermissionService: vi.fn(() => ({
    // 默认 department 规则：dept_1 全员可见
    getDataScopeResolver: vi.fn().mockResolvedValue({
      rule: { kind: 'department', own: true },
      allowedDepartmentIds: ['dept_1'],
      allowedUserIds: ['user_1', 'user_2'],
    }),
  })),
}));

vi.mock('../../lib/logger', () => ({
  logger: { info: vi.fn(), error: vi.fn(), warn: vi.fn() },
}));

import { createTeamShareService, __clearTeamShareCacheForTests } from '../teamShareService';
import { runWithCompanyContext } from '../../auth/requestCompanyContext';
import { logger } from '../../lib/logger';

const MANAGER = { userId: 'user_mgr', roles: ['manager'], roleIds: [], departmentIds: ['dept_1'], permissions: [] } as any;
const SALES = { userId: 'user_1', roles: ['sales'], roleIds: ['role-sales'], departmentIds: ['dept_1'], permissions: [] } as any;

function makePrisma(overrides: Record<string, any> = {}) {
  const auditLogCreate = overrides.auditLogCreate ?? vi.fn().mockResolvedValue({});
  return {
    teamMember: {
      findMany: overrides.teamMemberFindMany ?? vi.fn().mockResolvedValue([
        { teamId: 'team_1' },
      ]),
      findFirst: overrides.teamMemberFindFirst ?? vi.fn().mockResolvedValue(null),
    },
    team: {
      findUnique: overrides.teamFindUnique ?? vi.fn().mockResolvedValue({ id: 'team_1', deletedAt: null, status: 'active' }),
      findFirst: overrides.teamFindFirst ?? vi.fn().mockResolvedValue(null),
      update: overrides.teamUpdate ?? vi.fn().mockResolvedValue({}),
      updateMany: overrides.teamUpdateMany ?? vi.fn().mockResolvedValue({ count: 1 }),
    },
    teamDataGrant: {
      findMany: overrides.grantFindMany ?? vi.fn().mockResolvedValue([]),
      findFirst: overrides.grantFindFirst ?? vi.fn().mockResolvedValue(null),
      findUnique: overrides.grantFindUnique ?? vi.fn().mockResolvedValue(null),
      upsert: overrides.grantUpsert ?? vi.fn().mockResolvedValue({}),
      update: overrides.grantUpdate ?? vi.fn().mockResolvedValue({}),
      updateMany: overrides.grantUpdateMany ?? vi.fn().mockResolvedValue({ count: 0 }),
    },
    relation: {
      findFirst: overrides.relationFindFirst ?? vi.fn().mockResolvedValue({ id: 'REL__1', ownerId: 'user_1', departmentId: 'dept_1', salesRepIds: ['user_1'] }),
    },
    auditLog: {
      create: auditLogCreate,
    },
    $transaction: overrides.$transaction ?? vi.fn(async (fn: any) => fn({
      teamDataGrant: {
        upsert: overrides.grantUpsert ?? vi.fn().mockResolvedValue({}),
        updateMany: overrides.grantUpdateMany ?? vi.fn().mockResolvedValue({ count: 2 }),
      },
      team: {
        update: overrides.teamUpdate ?? vi.fn().mockResolvedValue({}),
        updateMany: overrides.teamUpdateMany ?? vi.fn().mockResolvedValue({ count: 1 }),
      },
      auditLog: {
        create: auditLogCreate,
      },
    })),
  } as any;
}

beforeEach(() => {
  vi.clearAllMocks();
  __clearTeamShareCacheForTests();
});

describe('explicit fresh membership/grant lookup preserves the default read cache contract', () => {
  it('a revoked shared customer is absent in fresh mode while legacy cached reads retain their documented TTL', async () => {
    const grants = vi.fn().mockResolvedValue([{ entityId: 'REL_REVOKED' }]);
    const db = makePrisma({ grantFindMany: grants }); const service = createTeamShareService(db);
    expect(await service.getActiveGrantedRelationIds('user_1')).toEqual(['REL_REVOKED']);
    grants.mockResolvedValue([]);
    expect(await service.getActiveGrantedRelationIds('user_1', { fresh: true })).toEqual([]);
    expect(await service.getActiveGrantedRelationIds('user_1')).toEqual(['REL_REVOKED']);
    expect(grants).toHaveBeenCalledTimes(2);
  });
  it('a fresh grant-query fault propagates and cannot authorize from the cached positive result', async () => {
    const grants = vi.fn().mockResolvedValue([{ entityId: 'REL_REVOKED' }]);
    const service = createTeamShareService(makePrisma({ grantFindMany: grants }));
    await service.getActiveGrantedRelationIds('user_1'); grants.mockRejectedValue(new Error('GRANT_READ_FAILED'));
    await expect(service.getActiveGrantedRelationIds('user_1', { fresh: true })).rejects.toThrow('GRANT_READ_FAILED');
  });
});

describe('relation write handoff uses current membership when requested', () => {
  function sharedDb() {
    return makePrisma({
      relationFindFirst: vi.fn().mockResolvedValue({ ownerId: 'other', departmentId: 'other-dept', salesRepIds: [] }),
      grantFindMany: vi.fn().mockImplementation(async ({ select }: any) => (
        select?.permission ? [{ permission: 'read+followup' }] : [{ entityId: 'REL_SHARED' }]
      )),
    });
  }
  it('leaving a team blocks a fresh handoff even with a warm positive read cache and an active team grant', async () => {
    const db = sharedDb(); const service = createTeamShareService(db);
    expect(await service.resolveRelationAccess(SALES, 'REL_SHARED')).toBe('team-followup');
    db.teamMember.findMany.mockResolvedValue([]);
    expect(await service.resolveRelationAccess(SALES, 'REL_SHARED', { fresh: true })).toBe('none');
    expect(await service.resolveRelationAccess(SALES, 'REL_SHARED')).toBe('team-followup');
  });
  it('fresh membership faults propagate rather than authorize from a prior positive cache', async () => {
    const db = sharedDb(); const service = createTeamShareService(db);
    await service.resolveRelationAccess(SALES, 'REL_SHARED');
    db.teamMember.findMany.mockRejectedValue(new Error('CURRENT_MEMBERSHIP_FAILED'));
    await expect(service.resolveRelationAccess(SALES, 'REL_SHARED', { fresh: true })).rejects.toThrow('CURRENT_MEMBERSHIP_FAILED');
  });
  it('a newly granted membership can participate immediately without replacing the optional read cache', async () => {
    const db = sharedDb(); db.teamMember.findMany.mockResolvedValue([]);
    const service = createTeamShareService(db);
    expect(await service.resolveRelationAccess(SALES, 'REL_SHARED')).toBe('none');
    db.teamMember.findMany.mockResolvedValue([{ teamId: 'team_1' }]);
    expect(await service.resolveRelationAccess(SALES, 'REL_SHARED', { fresh: true })).toBe('team-followup');
    expect(await service.resolveRelationAccess(SALES, 'REL_SHARED')).toBe('none');
  });
});

// ═══════════════════════════════════════════════════════════════
// 授权引擎
// ═══════════════════════════════════════════════════════════════

describe('grantEntitiesToTeam 授权', () => {
  it('T-24：无该实体行级写权限 → GRANT_SCOPE_BLOCKED（双重门禁第 2 层）', async () => {
    const prisma = makePrisma({
      relationFindFirst: vi.fn().mockResolvedValue({ id: 'REL__X', ownerId: 'user_other', departmentId: 'dept_9', salesRepIds: [] }),
    });
    const svc = createTeamShareService(prisma);
    const r = await svc.grantEntitiesToTeam(MANAGER, 'team_1', [{ entityType: 'relation', entityId: 'REL__X', permission: 'read' }]);
    expect(r.ok).toBe(false);
    expect(r.error!.code).toBe('GRANT_SCOPE_BLOCKED');
  });

  it('T-22：普通业务员（非组长非主管）不可授权 → FORBIDDEN（双重门禁第 1 层）', async () => {
    const prisma = makePrisma({
      teamMemberFindFirst: vi.fn().mockResolvedValue(null), // 非组长
      teamFindFirst: vi.fn().mockResolvedValue(null),
    });
    const svc = createTeamShareService(prisma);
    const r = await svc.grantEntitiesToTeam(SALES, 'team_1', [{ entityType: 'relation', entityId: 'REL__1', permission: 'read' }]);
    expect(r.ok).toBe(false);
    expect(r.error!.code).toBe('FORBIDDEN');
  });

  it('组长可授权本组（TeamMember.role=leader 通道）', async () => {
    const grantUpsert = vi.fn().mockResolvedValue({});
    const prisma = makePrisma({
      teamMemberFindFirst: vi.fn().mockResolvedValue({ id: 'tm_1' }), // leader
      grantUpsert,
    });
    const svc = createTeamShareService(prisma);
    const r = await svc.grantEntitiesToTeam(SALES, 'team_1', [{ entityType: 'relation', entityId: 'REL__1', permission: 'read+followup' }]);
    expect(r.ok).toBe(true);
    expect(grantUpsert).toHaveBeenCalledTimes(1);
  });

  it('T-25：向已解散组建授权 → TEAM_DISSOLVED', async () => {
    const prisma = makePrisma({
      teamFindUnique: vi.fn().mockResolvedValue({ id: 'team_1', deletedAt: BigInt(1), status: 'dissolved' }),
    });
    const svc = createTeamShareService(prisma);
    const r = await svc.grantEntitiesToTeam(MANAGER, 'team_1', [{ entityType: 'relation', entityId: 'REL__1', permission: 'read' }]);
    expect(r.ok).toBe(false);
    expect(r.error!.code).toBe('TEAM_DISSOLVED');
  });

  it('W162: 向停用组（inactive）或 status=dissolved 组授权被拒', async () => {
    const inactivePrisma = makePrisma({
      teamFindUnique: vi.fn().mockResolvedValue({ id: 'team_1', deletedAt: null, status: 'inactive' }),
    });
    const inactiveRes = await createTeamShareService(inactivePrisma).grantEntitiesToTeam(MANAGER, 'team_1', [{ entityType: 'relation', entityId: 'REL__1', permission: 'read' }]);
    expect(inactiveRes.ok).toBe(false);
    expect(inactiveRes.error!.code).toBe('INVALID_GRANT');
    expect(inactivePrisma.$transaction).not.toHaveBeenCalled();

    const dissolvedStatusPrisma = makePrisma({
      teamFindUnique: vi.fn().mockResolvedValue({ id: 'team_1', deletedAt: null, status: 'dissolved' }),
    });
    const dissolvedRes = await createTeamShareService(dissolvedStatusPrisma).grantEntitiesToTeam(MANAGER, 'team_1', [{ entityType: 'relation', entityId: 'REL__1', permission: 'read' }]);
    expect(dissolvedRes.ok).toBe(false);
    expect(dissolvedRes.error!.code).toBe('TEAM_DISSOLVED');
    expect(dissolvedStatusPrisma.$transaction).not.toHaveBeenCalled();

    const missingStatusPrisma = makePrisma({
      teamFindUnique: vi.fn().mockResolvedValue({ id: 'team_1', deletedAt: null }),
    });
    const missingStatusRes = await createTeamShareService(missingStatusPrisma).grantEntitiesToTeam(MANAGER, 'team_1', [{ entityType: 'relation', entityId: 'REL__1', permission: 'read' }]);
    expect(missingStatusRes.ok).toBe(false);
    expect(missingStatusRes.error!.code).toBe('INVALID_GRANT');
    expect(missingStatusPrisma.$transaction).not.toHaveBeenCalled();
  });

  it('W163 P2: isTeamLeader / canManageTeam excludes dissolved and inactive teams in both queries', async () => {
    const teamMemberFindFirst = vi.fn().mockImplementation(async ({ where }: any) => {
      if (where?.team?.deletedAt === null && where?.team?.status === 'active') return null;
      return { id: 'tm_stale_leader' };
    });
    const teamFindFirst = vi.fn().mockImplementation(async ({ where }: any) => {
      if (where?.deletedAt === null && where?.status === 'active') return null;
      return { id: 'team_inactive' };
    });
    const prisma = makePrisma({ teamMemberFindFirst, teamFindFirst });
    const svc = createTeamShareService(prisma);

    expect(await svc.canManageTeam(SALES, 'team_inactive')).toBe(false);
    expect(teamMemberFindFirst).toHaveBeenCalledWith({
      where: { teamId: 'team_inactive', userId: SALES.userId, role: 'leader', leftAt: null, team: { deletedAt: null, status: 'active' } },
      select: { id: true },
    });
    expect(teamFindFirst).toHaveBeenCalledWith({
      where: { id: 'team_inactive', leaderId: SALES.userId, deletedAt: null, status: 'active' },
      select: { id: true },
    });
  });

  it('T-14：实体已软删 → ENTITY_NOT_FOUND', async () => {
    const prisma = makePrisma({
      relationFindFirst: vi.fn().mockResolvedValue(null),
    });
    const svc = createTeamShareService(prisma);
    const r = await svc.grantEntitiesToTeam(MANAGER, 'team_1', [{ entityType: 'relation', entityId: 'REL__GONE', permission: 'read' }]);
    expect(r.ok).toBe(false);
    expect(r.error!.code).toBe('ENTITY_NOT_FOUND');
  });

  it('T-41（v2.2）：confidential 档案禁止组共享 → SENSITIVE_ENTITY_NOT_SHAREABLE', async () => {
    const prisma = makePrisma({
      relationFindFirst: vi.fn().mockResolvedValue({ id: 'REL__SECRET', ownerId: 'user_1', departmentId: 'dept_1', salesRepIds: ['user_1'], sensitivity: 'confidential' }),
    });
    const svc = createTeamShareService(prisma);
    const r = await svc.grantEntitiesToTeam(MANAGER, 'team_1', [{ entityType: 'relation', entityId: 'REL__SECRET', permission: 'read' }]);
    expect(r.ok).toBe(false);
    expect(r.error!.code).toBe('SENSITIVE_ENTITY_NOT_SHAREABLE');
  });

  it('T-12：重复授权 = upsert 复活语义（revokedAt 置 null + 更新 permission）', async () => {
    const grantUpsert = vi.fn().mockResolvedValue({});
    const prisma = makePrisma({ grantUpsert });
    const svc = createTeamShareService(prisma);
    await svc.grantEntitiesToTeam(MANAGER, 'team_1', [{ entityType: 'relation', entityId: 'REL__1', permission: 'read' }]);
    await svc.grantEntitiesToTeam(MANAGER, 'team_1', [{ entityType: 'relation', entityId: 'REL__1', permission: 'read+followup' }]);
    expect(grantUpsert).toHaveBeenCalledTimes(2);
    const secondCall = grantUpsert.mock.calls[1][0];
    expect(secondCall.update.permission).toBe('read+followup');
    expect(secondCall.update.revokedAt).toBeNull(); // 复活语义
  });

  it('非法 permission → INVALID_GRANT', async () => {
    const prisma = makePrisma();
    const svc = createTeamShareService(prisma);
    const r = await svc.grantEntitiesToTeam(MANAGER, 'team_1', [{ entityType: 'relation', entityId: 'REL__1', permission: 'write' as any }]);
    expect(r.ok).toBe(false);
    expect(r.error!.code).toBe('INVALID_GRANT');
  });
});

// ═══════════════════════════════════════════════════════════════
// 撤销
// ═══════════════════════════════════════════════════════════════

describe('revokeGrant 撤销', () => {
  it('T-08：软撤销 + reason 必填', async () => {
    const grantUpdate = vi.fn().mockResolvedValue({});
    const prisma = makePrisma({
      grantFindUnique: vi.fn().mockResolvedValue({ id: 'g_1', revokedAt: null }),
      grantUpdate,
    });
    const svc = createTeamShareService(prisma);
    const noReason = await svc.revokeGrant(MANAGER, 'team_1', 'relation', 'REL__1', '');
    expect(noReason.ok).toBe(false);
    expect(noReason.error!.code).toBe('INVALID_GRANT');

    const r = await svc.revokeGrant(MANAGER, 'team_1', 'relation', 'REL__1', '项目结束');
    expect(r.ok).toBe(true);
    expect(grantUpdate).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: 'g_1' },
      data: expect.objectContaining({ revokeReason: '项目结束', revokedBy: 'user_mgr' }),
    }));
  });

  it('幂等：已撤销的授权再次撤销直接成功', async () => {
    const prisma = makePrisma({
      grantFindUnique: vi.fn().mockResolvedValue({ id: 'g_1', revokedAt: new Date() }),
    });
    const svc = createTeamShareService(prisma);
    const r = await svc.revokeGrant(MANAGER, 'team_1', 'relation', 'REL__1', '再撤');
    expect(r.ok).toBe(true);
    expect((r.data as any).revoked).toBe(false);
  });
});

// ═══════════════════════════════════════════════════════════════
// 解散事务（§9.2）
// ═══════════════════════════════════════════════════════════════

describe('dissolveTeam 解散', () => {
  it('T-04：事务内批量 revoke + 软删组 + fail-closed 同事务审计', async () => {
    const grantUpdateMany = vi.fn().mockResolvedValue({ count: 3 });
    const teamUpdateMany = vi.fn().mockResolvedValue({ count: 1 });
    const auditLogCreate = vi.fn().mockResolvedValue({ id: 'alog_1' });
    const prisma = makePrisma({
      grantUpdateMany,
      teamUpdateMany,
      auditLogCreate,
      teamFindUnique: vi.fn().mockResolvedValue({ id: 'team_1', deletedAt: null, department: { companyId: 'co-1' } }),
    });
    const svc = createTeamShareService(prisma);
    const r = await svc.dissolveTeam(MANAGER, 'team_1', '127.0.0.1');
    expect(r.ok).toBe(true);
    expect((r.data as any).revokedGrants).toBe(3);
    expect(teamUpdateMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: 'team_1', deletedAt: null },
      data: expect.objectContaining({ deletedAt: expect.any(BigInt), status: 'dissolved' }),
    }));
    expect(grantUpdateMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { teamId: 'team_1', revokedAt: null },
      data: expect.objectContaining({ revokeReason: 'team dissolved' }),
    }));
    expect(auditLogCreate).toHaveBeenCalledWith({
      data: expect.objectContaining({
        actorId: MANAGER.userId,
        action: 'team_dissolve',
        targetType: 'Team',
        targetId: 'team_1',
        companyId: 'co-1',
        ip: '127.0.0.1',
        detail: { operatorId: MANAGER.userId, teamId: 'team_1', revokedGrants: 3 },
      }),
    });
  });

  it('W162: dissolveTeam 审计写入失败时 fail-closed 返回 INTERNAL_ERROR', async () => {
    const auditLogCreate = vi.fn().mockRejectedValue(new Error('AUDIT_DOWN'));
    const prisma = makePrisma({ auditLogCreate });
    const svc = createTeamShareService(prisma);
    const r = await svc.dissolveTeam(MANAGER, 'team_1');
    expect(r.ok).toBe(false);
    expect(r.error!.code).toBe('INTERNAL_ERROR');
  });

  it('并发重复解散（updateMany count=0）→ TEAM_DISSOLVED 且不改授权行', async () => {
    const grantUpdateMany = vi.fn().mockResolvedValue({ count: 2 });
    const teamUpdateMany = vi.fn().mockResolvedValue({ count: 0 });
    const prisma = makePrisma({ grantUpdateMany, teamUpdateMany });
    const svc = createTeamShareService(prisma);
    const r = await svc.dissolveTeam(MANAGER, 'team_1');
    expect(r.ok).toBe(false);
    expect(r.error!.code).toBe('TEAM_DISSOLVED');
    expect(grantUpdateMany).not.toHaveBeenCalled();
  });

  it('解散异常不泄露原始错误详情，仅服务端记录日志', async () => {
    const prisma = makePrisma({
      $transaction: vi.fn().mockRejectedValue(new Error('postgresql://admin:secret@internal:5432/db failed')),
    });
    const svc = createTeamShareService(prisma);
    const r = await svc.dissolveTeam(MANAGER, 'team_1');
    expect(r.ok).toBe(false);
    expect(r.error!.code).toBe('INTERNAL_ERROR');
    expect(r.error!.message).toBe('解散小组失败，请稍后重试');
    expect(r.error!.message).not.toContain('secret');
    expect(vi.mocked(logger.error)).toHaveBeenCalledWith(
      '[TeamShare] dissolve failed',
      expect.objectContaining({ teamId: 'team_1', error: expect.stringContaining('secret') }),
    );
  });

  it('公司后缀系统角色 ID（systemRoleCode）可正常解散/管理小组', async () => {
    const teamUpdateMany = vi.fn().mockResolvedValue({ count: 1 });
    const prisma = makePrisma({ teamUpdateMany });
    const svc = createTeamShareService(prisma);
    const companyManager = { userId: 'mgr-co1', roles: [], roleIds: ['role-sales-manager@company-1'], departmentIds: [], permissions: [] } as any;
    const r = await svc.dissolveTeam(companyManager, 'team_1');
    expect(r.ok).toBe(true);
    expect(teamUpdateMany).toHaveBeenCalledTimes(1);
  });

  it('授权/撤销异常不泄露原始错误详情', async () => {
    const prismaGrant = makePrisma({
      $transaction: vi.fn().mockRejectedValue(new Error('grant secret stack detail')),
    });
    const grantRes = await createTeamShareService(prismaGrant).grantEntitiesToTeam(MANAGER, 'team_1', [
      { entityType: 'relation', entityId: 'REL__1', permission: 'read' },
    ]);
    expect(grantRes.ok).toBe(false);
    expect(grantRes.error!.code).toBe('INTERNAL_ERROR');
    expect(grantRes.error!.message).not.toContain('secret');

    const prismaRevoke = makePrisma({
      grantFindUnique: vi.fn().mockResolvedValue({ id: 'g_1', revokedAt: null }),
      grantUpdate: vi.fn().mockRejectedValue(new Error('revoke secret stack detail')),
    });
    const revokeRes = await createTeamShareService(prismaRevoke).revokeGrant(MANAGER, 'team_1', 'relation', 'REL__1', '测试');
    expect(revokeRes.ok).toBe(false);
    expect(revokeRes.error!.code).toBe('INTERNAL_ERROR');
    expect(revokeRes.error!.message).not.toContain('secret');
  });

  it('T-05：重复解散 → TEAM_DISSOLVED（幂等保护）', async () => {
    const prisma = makePrisma({
      teamFindUnique: vi.fn().mockResolvedValue({ id: 'team_1', deletedAt: BigInt(1) }),
    });
    const svc = createTeamShareService(prisma);
    const r = await svc.dissolveTeam(MANAGER, 'team_1');
    expect(r.ok).toBe(false);
    expect(r.error!.code).toBe('TEAM_DISSOLVED');
  });

  it('普通业务员不可解散 → FORBIDDEN', async () => {
    const prisma = makePrisma();
    const svc = createTeamShareService(prisma);
    const r = await svc.dissolveTeam(SALES, 'team_1');
    expect(r.ok).toBe(false);
    expect(r.error!.code).toBe('FORBIDDEN');
  });

  it('W142 Pack C: auth/FORBIDDEN precedes expectedUpdatedAt validation and conflict checks (no 409 oracle)', async () => {
    const prisma = makePrisma({
      teamFindUnique: vi.fn().mockResolvedValue({ id: 'team_1', deletedAt: null, updatedAt: new Date('2026-11-15T00:00:00.000Z') }),
    });
    const svc = createTeamShareService(prisma);
    const unauth = await svc.dissolveTeam(null, 'team_1', null, '2026-02-31T00:00:00Z');
    expect(unauth.ok).toBe(false);
    expect(unauth.error!.code).toBe('UNAUTHORIZED');
    const forbidden = await svc.dissolveTeam(SALES, 'team_1', null, '2026-11-14T00:00:00.000Z');
    expect(forbidden.ok).toBe(false);
    expect(forbidden.error!.code).toBe('FORBIDDEN');
    expect(prisma.team.findUnique).not.toHaveBeenCalled();
  });

  it('W142 Pack C: enforces strict ISO expectedUpdatedAt, matches CAS updateMany, and distinguishes version conflict vs dissolved vs missing', async () => {
    const ts = new Date('2026-11-15T00:00:00.000Z');
    const staleTs = '2026-11-14T00:00:00.000Z';

    for (const bad of [null, '', 42, {}, [], 'bad-date', '2026-02-31T00:00:00.000Z', '2026-11-15T00:00:00']) {
      const prisma = makePrisma();
      const r = await createTeamShareService(prisma).dissolveTeam(MANAGER, 'team_1', null, bad);
      expect(r.ok).toBe(false);
      expect(r.error!.code).toBe('INVALID_INPUT');
      expect(prisma.team.findUnique).not.toHaveBeenCalled();
    }

    // Stale version rejected before transaction with zero grant revokes
    const staleGrants = vi.fn();
    const stalePrisma = makePrisma({
      teamFindUnique: vi.fn().mockResolvedValue({ id: 'team_1', deletedAt: null, updatedAt: ts }),
      grantUpdateMany: staleGrants,
    });
    const staleRes = await createTeamShareService(stalePrisma).dissolveTeam(MANAGER, 'team_1', null, staleTs);
    expect(staleRes.ok).toBe(false);
    expect(staleRes.error!.code).toBe('TEAM_VERSION_CONFLICT');
    expect(staleGrants).not.toHaveBeenCalled();

    // Already dissolved takes precedence over stale version
    const dissolvedPrisma = makePrisma({
      teamFindUnique: vi.fn().mockResolvedValue({ id: 'team_1', deletedAt: BigInt(10), updatedAt: ts }),
    });
    const dissolvedRes = await createTeamShareService(dissolvedPrisma).dissolveTeam(MANAGER, 'team_1', null, staleTs);
    expect(dissolvedRes.ok).toBe(false);
    expect(dissolvedRes.error!.code).toBe('TEAM_DISSOLVED');

    // Missing updatedAt on row fails closed with TEAM_VERSION_CONFLICT when caller supplies expectedUpdatedAt
    const missingTsPrisma = makePrisma({
      teamFindUnique: vi.fn().mockResolvedValue({ id: 'team_1', deletedAt: null }),
    });
    const missingTsRes = await createTeamShareService(missingTsPrisma).dissolveTeam(MANAGER, 'team_1', null, ts.toISOString());
    expect(missingTsRes.ok).toBe(false);
    expect(missingTsRes.error!.code).toBe('TEAM_VERSION_CONFLICT');

    // Matching version succeeds and passes updatedAt into CAS updateMany
    const teamUpdateMany = vi.fn().mockResolvedValue({ count: 1 });
    const grantUpdateMany = vi.fn().mockResolvedValue({ count: 2 });
    const okPrisma = makePrisma({
      teamFindUnique: vi.fn().mockResolvedValue({ id: 'team_1', deletedAt: null, updatedAt: ts }),
      teamUpdateMany,
      grantUpdateMany,
    });
    const okRes = await createTeamShareService(okPrisma).dissolveTeam(MANAGER, 'team_1', null, ts.toISOString());
    expect(okRes.ok).toBe(true);
    expect(teamUpdateMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: 'team_1', deletedAt: null, updatedAt: ts },
    }));

    // TOCTOU: count=0 while still undeleted -> TEAM_VERSION_CONFLICT (zero grant revokes)
    const makeRacePrisma = (latest: any) => {
      const grants = vi.fn();
      const prisma = makePrisma({
        teamFindUnique: vi.fn().mockResolvedValue({ id: 'team_1', deletedAt: null, updatedAt: ts }),
        grantUpdateMany: grants,
        $transaction: vi.fn(async (fn: any) => fn({
          team: {
            updateMany: vi.fn().mockResolvedValue({ count: 0 }),
            findUnique: vi.fn().mockResolvedValue(latest),
            findFirst: vi.fn().mockResolvedValue(latest),
          },
          teamDataGrant: { updateMany: grants },
        })),
      });
      return { prisma, grants };
    };
    const editRace = makeRacePrisma({ id: 'team_1', deletedAt: null });
    expect((await createTeamShareService(editRace.prisma).dissolveTeam(MANAGER, 'team_1', null, ts.toISOString())).error!.code).toBe('TEAM_VERSION_CONFLICT');
    expect(editRace.grants).not.toHaveBeenCalled();

    const dissolveRace = makeRacePrisma({ id: 'team_1', deletedAt: BigInt(999) });
    expect((await createTeamShareService(dissolveRace.prisma).dissolveTeam(MANAGER, 'team_1', null, ts.toISOString())).error!.code).toBe('TEAM_DISSOLVED');
    expect(dissolveRace.grants).not.toHaveBeenCalled();

    const deleteRace = makeRacePrisma(null);
    expect((await createTeamShareService(deleteRace.prisma).dissolveTeam(MANAGER, 'team_1', null, ts.toISOString())).error!.code).toBe('TEAM_NOT_FOUND');
    expect(deleteRace.grants).not.toHaveBeenCalled();
  });
});

// ═══════════════════════════════════════════════════════════════
// 访问档位（§6.2）
// ═══════════════════════════════════════════════════════════════

describe('resolveRelationAccess 档位解析', () => {
  it('写权限命中 → owner（全权，v2.1 档位）', async () => {
    const prisma = makePrisma(); // REL__1 归属 dept_1，actor 在 allowedUserIds
    const svc = createTeamShareService(prisma);
    const mode = await svc.resolveRelationAccess(MANAGER, 'REL__1');
    expect(mode).toBe('owner');
  });

  it('team-read：组共享 read 档', async () => {
    const prisma = makePrisma({
      relationFindFirst: vi.fn()
        // hasRelationWriteAccess 查实体（无写权限：user_x 的实体）
        .mockResolvedValueOnce({ id: 'REL__2', ownerId: 'user_x', departmentId: 'dept_9', salesRepIds: [] })
        // resolveRelationAccess 里的 grant 查询前还有一次 findFirst？不——grant 走 teamDataGrant.findFirst
        .mockResolvedValue({ id: 'REL__2', ownerId: 'user_x', departmentId: 'dept_9', salesRepIds: [] }),
      teamMemberFindMany: vi.fn().mockResolvedValue([{ teamId: 'team_1' }]),
      grantFindMany: vi.fn().mockResolvedValue([{ entityId: 'REL__2' }]),
      grantFindFirst: vi.fn().mockResolvedValue({ permission: 'read' }),
    });
    const svc = createTeamShareService(prisma);
    const mode = await svc.resolveRelationAccess(MANAGER, 'REL__2');
    expect(mode).toBe('team-read');
  });

  it('team-followup：组共享 read+followup 档', async () => {
    const prisma = makePrisma({
      relationFindFirst: vi.fn().mockResolvedValue({ id: 'REL__2', ownerId: 'user_x', departmentId: 'dept_9', salesRepIds: [] }),
      teamMemberFindMany: vi.fn().mockResolvedValue([{ teamId: 'team_1' }]),
      grantFindMany: vi.fn().mockImplementation(async ({ select }: any) => (
        select?.permission ? [{ permission: 'read+followup' }] : [{ entityId: 'REL__2' }]
      )),
    });
    const svc = createTeamShareService(prisma);
    const mode = await svc.resolveRelationAccess(MANAGER, 'REL__2');
    expect(mode).toBe('team-followup');
  });

  it('none：既无部门维也无组共享', async () => {
    const prisma = makePrisma({
      relationFindFirst: vi.fn().mockResolvedValue({ id: 'REL__3', ownerId: 'user_x', departmentId: 'dept_9', salesRepIds: [] }),
      teamMemberFindMany: vi.fn().mockResolvedValue([{ teamId: 'team_1' }]),
      grantFindMany: vi.fn().mockResolvedValue([]), // 无组授权
    });
    const svc = createTeamShareService(prisma);
    const mode = await svc.resolveRelationAccess(MANAGER, 'REL__3');
    expect(mode).toBe('none');
  });
});

// ═══════════════════════════════════════════════════════════════
// 小组维 ID 解析（§5.2 缓存）
// ═══════════════════════════════════════════════════════════════

describe('getActiveGrantedRelationIds 归属解析', () => {
  it('过滤已退组（leftAt）与已撤销授权', async () => {
    const prisma = makePrisma({
      teamMemberFindMany: vi.fn().mockResolvedValue([{ teamId: 'team_1' }, { teamId: 'team_2' }]),
      grantFindMany: vi.fn().mockResolvedValue([
        { entityId: 'REL__A' },
        { entityId: 'REL__B' },
        { entityId: 'REL__A' }, // 去重
      ]),
    });
    const svc = createTeamShareService(prisma);
    const ids = await svc.getActiveGrantedRelationIds('user_1');
    expect(ids).toEqual(['REL__A', 'REL__B']);
  });

  it('60s 进程内缓存：第二次调用不查库', async () => {
    const teamMemberFindMany = vi.fn().mockResolvedValue([{ teamId: 'team_1' }]);
    const grantFindMany = vi.fn().mockResolvedValue([{ entityId: 'REL__A' }]);
    const prisma = makePrisma({ teamMemberFindMany, grantFindMany });
    const svc = createTeamShareService(prisma);
    await svc.getActiveGrantedRelationIds('user_1');
    await svc.getActiveGrantedRelationIds('user_1');
    expect(teamMemberFindMany).toHaveBeenCalledTimes(1);
    expect(grantFindMany).toHaveBeenCalledTimes(1);
  });

  it('用户不在任何组 → 空数组（不查授权）', async () => {
    const grantFindMany = vi.fn().mockResolvedValue([]);
    const prisma = makePrisma({
      teamMemberFindMany: vi.fn().mockResolvedValue([]),
      grantFindMany,
    });
    const svc = createTeamShareService(prisma);
    const ids = await svc.getActiveGrantedRelationIds('user_1');
    expect(ids).toEqual([]);
    expect(grantFindMany).not.toHaveBeenCalled();
  });

  it('跨公司隔离：userTeamsCache 按 companyId 分桶，查询携带 department.companyId，companyId=null 返回空且不查库', async () => {
    const teamMemberFindMany = vi.fn()
      .mockResolvedValueOnce([{ teamId: 'team_co1' }])
      .mockResolvedValueOnce([{ teamId: 'team_co2' }]);
    const grantFindMany = vi.fn()
      .mockResolvedValueOnce([{ entityId: 'REL_CO1' }])
      .mockResolvedValueOnce([{ entityId: 'REL_CO2' }]);
    const prisma = makePrisma({ teamMemberFindMany, grantFindMany });
    const svc = createTeamShareService(prisma);

    const co1 = await runWithCompanyContext('co-1', () => svc.getActiveGrantedRelationIds('user_1'));
    const co2 = await runWithCompanyContext('co-2', () => svc.getActiveGrantedRelationIds('user_1'));
    const noCompany = await runWithCompanyContext(null, () => svc.getActiveGrantedRelationIds('user_1'));
    const co1Cached = await runWithCompanyContext('co-1', () => svc.getActiveGrantedRelationIds('user_1'));

    expect(co1).toEqual(['REL_CO1']);
    expect(co2).toEqual(['REL_CO2']);
    expect(noCompany).toEqual([]);
    expect(co1Cached).toEqual(['REL_CO1']);
    expect(teamMemberFindMany).toHaveBeenCalledTimes(2);
    expect(teamMemberFindMany.mock.calls[0][0].where.team).toEqual({ deletedAt: null, status: 'active', department: { companyId: 'co-1' } });
    expect(teamMemberFindMany.mock.calls[1][0].where.team).toEqual({ deletedAt: null, status: 'active', department: { companyId: 'co-2' } });
    expect(grantFindMany.mock.calls[0][0].where.team).toEqual({ deletedAt: null, status: 'active', department: { companyId: 'co-1' } });
    expect(grantFindMany.mock.calls[1][0].where.team).toEqual({ deletedAt: null, status: 'active', department: { companyId: 'co-2' } });
  });

  it('W78-Fix-NeonBE: 无 ALS 时按 actor.companyId 分桶隔离并精准失效缓存，dissolveTeam 限定 department.companyId', async () => {
    const teamMemberFindMany = vi.fn().mockResolvedValue([{ teamId: 'team_a' }]);
    const grantFindMany = vi.fn().mockResolvedValue([{ entityId: 'REL_A' }]);
    const teamFindFirst = vi.fn().mockResolvedValue({ id: 'team_a', deletedAt: null, status: 'active' });
    const teamUpdateMany = vi.fn().mockResolvedValue({ count: 1 });
    const grantUpdateMany = vi.fn().mockResolvedValue({ count: 1 });
    const prisma = makePrisma({
      teamMemberFindMany,
      grantFindMany,
      teamFindFirst,
      teamUpdateMany,
      grantUpdateMany,
      grantFindUnique: vi.fn().mockResolvedValue({ id: 'g_a', revokedAt: null }),
      relationFindFirst: vi.fn().mockResolvedValue({ id: 'REL_A', ownerId: 'user_other', departmentId: 'dept_9', salesRepIds: [] }),
      grantFindFirst: vi.fn().mockResolvedValue({ permission: 'read' }),
    });
    (prisma.relation as any).findMany = vi.fn().mockResolvedValue([]);
    const svc = createTeamShareService(prisma);

    const actorCoA = { userId: 'user_mgr', roles: ['manager'], roleIds: [], departmentIds: ['dept_1'], permissions: [], companyId: 'co-a' } as any;
    const actorGlobal = { userId: 'user_mgr', roles: ['manager'], roleIds: [], departmentIds: ['dept_1'], permissions: [] } as any;

    // 预热 co-a 与 global 两个桶（无 ALS）
    expect(await svc.resolveVisibleRelationIds(actorCoA)).toEqual(['REL_A']);
    expect(await svc.resolveVisibleRelationIds(actorGlobal)).toEqual(['REL_A']);
    expect(teamMemberFindMany).toHaveBeenCalledTimes(2);
    expect(teamMemberFindMany.mock.calls[0][0].where.team).toEqual({ deletedAt: null, status: 'active', department: { companyId: 'co-a' } });
    expect(teamMemberFindMany.mock.calls[1][0].where.team).toEqual({ deletedAt: null, status: 'active' });

    // hasBizReadAccess & resolveRelationAccess 走 co-a 缓存桶不回源
    expect(await svc.hasBizReadAccess(actorCoA, 'REL_A')).toBe(true);
    expect(await svc.resolveRelationAccess(actorCoA, 'REL_A')).toBe('team-read');
    expect(teamMemberFindMany).toHaveBeenCalledTimes(2);

    // revokeGrant 应失效 co-a 桶，但不影响 global 桶
    const revoked = await svc.revokeGrant(actorCoA, 'team_a', 'relation', 'REL_A', 'cleanup');
    expect(revoked.ok).toBe(true);
    expect(await svc.resolveVisibleRelationIds(actorGlobal)).toEqual(['REL_A']);
    expect(teamMemberFindMany).toHaveBeenCalledTimes(2); // global 桶仍命中
    expect(await svc.resolveVisibleRelationIds(actorCoA)).toEqual(['REL_A']);
    expect(teamMemberFindMany).toHaveBeenCalledTimes(3); // co-a 桶已失效并重新查库
    expect(teamMemberFindMany.mock.calls[2][0].where.team).toEqual({ deletedAt: null, status: 'active', department: { companyId: 'co-a' } });

    // grantEntitiesToTeam 同样失效 co-a 桶（存在性 + hasRelationWriteAccess 共两次 findFirst）
    prisma.relation.findFirst.mockResolvedValue({ id: 'REL_A', ownerId: 'user_1', departmentId: 'dept_1', salesRepIds: ['user_1'] });
    const granted = await svc.grantEntitiesToTeam(actorCoA, 'team_a', [{ entityType: 'relation', entityId: 'REL_A', permission: 'read' }]);
    expect(granted.ok).toBe(true);
    expect(await svc.resolveVisibleRelationIds(actorCoA)).toEqual(['REL_A']);
    expect(teamMemberFindMany).toHaveBeenCalledTimes(4);

    // dissolveTeam 在有 effective companyId 时限定 lookup 与 CAS updateMany
    const dissolved = await svc.dissolveTeam(actorCoA, 'team_a');
    expect(dissolved.ok).toBe(true);
    expect(teamFindFirst).toHaveBeenCalledWith({
      where: { id: 'team_a', department: { companyId: 'co-a' } },
      select: { id: true, deletedAt: true, updatedAt: true, department: { select: { companyId: true } } },
    });
    expect(teamUpdateMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: 'team_a', deletedAt: null, department: { companyId: 'co-a' } },
      data: expect.objectContaining({ deletedAt: expect.any(BigInt), status: 'dissolved' }),
    }));
  });

  it('W162 P1-4: excludes inactive/dissolved teams from teamScope on fresh lookups', async () => {
    const teamMemberFindMany = vi.fn().mockImplementation(async ({ where }: any) => {
      if (where.team?.status !== 'active') return [{ teamId: 'team_inactive' }];
      return [];
    });
    const grantFindMany = vi.fn().mockResolvedValue([]);
    const prisma = makePrisma({ teamMemberFindMany, grantFindMany });
    const svc = createTeamShareService(prisma);

    const ids = await svc.getActiveGrantedRelationIds('user_1', { fresh: true, companyId: 'co-1' });
    expect(ids).toEqual([]);
    expect(teamMemberFindMany).toHaveBeenCalledWith({
      where: { userId: 'user_1', leftAt: null, team: { deletedAt: null, status: 'active', department: { companyId: 'co-1' } } },
      select: { teamId: true },
      take: 2000,
    });
    expect(grantFindMany).not.toHaveBeenCalled();
  });

  it('W162: getEntityTeamShares excludes inactive/dissolved teams via status=active filter', async () => {
    const grantFindMany = vi.fn().mockResolvedValue([]);
    const svc = createTeamShareService(makePrisma({ grantFindMany }));
    const chips = await svc.getEntityTeamShares('relation', 'REL__1');
    expect(chips).toEqual([]);
    expect(grantFindMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { entityType: 'relation', entityId: 'REL__1', revokedAt: null, team: { deletedAt: null, status: 'active' } },
    }));
  });

  it('W163 R2: getEntityTeamShares & loadUserTeamsUncached enforce department.companyId and fail closed on null/empty companyId', async () => {
    const grantFindMany = vi.fn().mockResolvedValue([]);
    const teamMemberFindMany = vi.fn().mockResolvedValue([{ teamId: 'team_1' }]);
    const svc = createTeamShareService(makePrisma({ grantFindMany, teamMemberFindMany }));

    // 非空 companyId → 限定 department.companyId
    await runWithCompanyContext('co-1', () => svc.getEntityTeamShares('relation', 'REL__1'));
    expect(grantFindMany).toHaveBeenLastCalledWith(expect.objectContaining({
      where: {
        entityType: 'relation',
        entityId: 'REL__1',
        revokedAt: null,
        team: { deletedAt: null, status: 'active', department: { companyId: 'co-1' } },
      },
    }));

    // null 或 '' → fail-closed 返回空数组且不查库
    grantFindMany.mockClear();
    teamMemberFindMany.mockClear();
    expect(await runWithCompanyContext(null, () => svc.getEntityTeamShares('relation', 'REL__1'))).toEqual([]);
    expect(await runWithCompanyContext('', () => svc.getEntityTeamShares('relation', 'REL__1'))).toEqual([]);
    expect(await runWithCompanyContext('', () => svc.getActiveGrantedRelationIds('user_1'))).toEqual([]);
    expect(await svc.getActiveGrantedRelationIds('user_1', { fresh: true, companyId: '' })).toEqual([]);
    expect(grantFindMany).not.toHaveBeenCalled();
    expect(teamMemberFindMany).not.toHaveBeenCalled();
  });

  it('W163 P2: getMyTeamSharesForEntities & resolveRelationAccess filter team.status=active', async () => {
    const grantFindMany = vi.fn().mockImplementation(async ({ select }: any) => (
      select?.permission ? [{ permission: 'read' }] : [{ entityId: 'REL__2' }]
    ));
    const prisma = makePrisma({
      relationFindFirst: vi.fn().mockResolvedValue({ id: 'REL__2', ownerId: 'user_other', departmentId: 'dept_9', salesRepIds: [] }),
      teamMemberFindMany: vi.fn().mockResolvedValue([{ teamId: 'team_1' }]),
      grantFindMany,
    });
    const svc = createTeamShareService(prisma);

    await svc.getMyTeamSharesForEntities('user_1', 'relation', ['REL__2']);
    expect(grantFindMany).toHaveBeenLastCalledWith(expect.objectContaining({
      where: {
        entityType: 'relation',
        entityId: { in: ['REL__2'] },
        teamId: { in: ['team_1'] },
        revokedAt: null,
        team: { deletedAt: null, status: 'active' },
      },
    }));

    expect(await svc.resolveRelationAccess(MANAGER, 'REL__2', { fresh: true })).toBe('team-read');
    expect(grantFindMany).toHaveBeenLastCalledWith(expect.objectContaining({
      where: {
        entityId: 'REL__2',
        entityType: 'relation',
        revokedAt: null,
        team: { deletedAt: null, status: 'active' },
        teamId: { in: ['team_1'] },
      },
      select: { permission: true },
      take: 100,
    }));
  });

  it('W163 P2: loadUserTeamsUncached filters team.status=active on both membership and grant lookups', async () => {
    const teamMemberFindMany = vi.fn().mockResolvedValue([{ teamId: 'team_active' }]);
    const grantFindMany = vi.fn().mockImplementation(async ({ where }: any) => {
      if (where?.team?.status !== 'active') return [{ entityId: 'REL_STALE' }];
      return [{ entityId: 'REL_ACTIVE' }];
    });
    const svc = createTeamShareService(makePrisma({ teamMemberFindMany, grantFindMany }));

    const ids = await svc.getActiveGrantedRelationIds('user_1', { fresh: true, companyId: 'co-1' });
    expect(ids).toEqual(['REL_ACTIVE']);
    expect(teamMemberFindMany).toHaveBeenCalledWith({
      where: { userId: 'user_1', leftAt: null, team: { deletedAt: null, status: 'active', department: { companyId: 'co-1' } } },
      select: { teamId: true },
      take: 2000,
    });
    expect(grantFindMany).toHaveBeenCalledWith({
      where: {
        teamId: { in: ['team_active'] },
        entityType: 'relation',
        revokedAt: null,
        team: { deletedAt: null, status: 'active', department: { companyId: 'co-1' } },
      },
      select: { entityId: true },
      take: 5000,
    });
  });
});

// ═══════════════════════════════════════════════════════════════
// v2.2 三层视野：L2 业务锚（hasBizReadAccess / writeKind 写权限 / resolveVisibleRelationIds）
// ═══════════════════════════════════════════════════════════════

import { createPermissionService } from '../../auth/permissionService';

describe('v2.2 L2 业务锚', () => {
  beforeEach(() => { __clearTeamShareCacheForTests(); });

  it('T-37：非跟进且非团队 → hasBizReadAccess false（业务层隔离核心）', async () => {
    const prisma = makePrisma({
      relationFindFirst: vi.fn().mockResolvedValue({ id: 'REL__X', ownerId: 'user_other', departmentId: 'dept_9', salesRepIds: [] }),
      teamMemberFindMany: vi.fn().mockResolvedValue([]),
    });
    const svc = createTeamShareService(prisma);
    expect(await svc.hasBizReadAccess(SALES, 'REL__X')).toBe(false);
  });

  it('T-39：组共享客户 → hasBizReadAccess true（团队业务互见）', async () => {
    const prisma = makePrisma({
      relationFindFirst: vi.fn().mockResolvedValue({ id: 'REL__TEAM', ownerId: 'user_other', departmentId: 'dept_9', salesRepIds: [] }),
      teamMemberFindMany: vi.fn().mockResolvedValue([{ teamId: 'team_1' }]),
      grantFindMany: vi.fn().mockResolvedValue([{ entityId: 'REL__TEAM' }]),
    });
    const svc = createTeamShareService(prisma);
    expect(await svc.hasBizReadAccess(SALES, 'REL__TEAM')).toBe(true);
  });

  it('T-40：all+write:self → hasRelationWriteAccess 走跟进人锚（salesRepIds 命中）', async () => {
    vi.mocked(createPermissionService).mockImplementation((() => ({
      getDataScopeResolver: vi.fn().mockResolvedValue({ rule: { kind: 'all', write: 'self' } }),
    })) as any);
    const prisma = makePrisma({
      relationFindFirst: vi.fn().mockResolvedValue({ id: 'REL__1', ownerId: 'user_other', departmentId: 'dept_9', salesRepIds: ['user_1'] }),
    });
    const svc = createTeamShareService(prisma);
    // 非 owner 但在 salesRepIds（协作跟进人）→ 可写
    expect(await svc.hasRelationWriteAccess(SALES, 'REL__1')).toBe(true);
  });

  it('T-40：all+write:self → 非 owner 非 salesRep → 不可写（图书馆可见 ≠ 可改）', async () => {
    vi.mocked(createPermissionService).mockImplementation((() => ({
      getDataScopeResolver: vi.fn().mockResolvedValue({ rule: { kind: 'all', write: 'self' } }),
    })) as any);
    const prisma = makePrisma({
      relationFindFirst: vi.fn().mockResolvedValue({ id: 'REL__X', ownerId: 'user_other', departmentId: 'dept_9', salesRepIds: [] }),
    });
    const svc = createTeamShareService(prisma);
    expect(await svc.hasRelationWriteAccess(SALES, 'REL__X')).toBe(false);
  });

  it('真全权角色（rule=all 无 write 覆盖）→ 写权限直通', async () => {
    vi.mocked(createPermissionService).mockImplementation((() => ({
      getDataScopeResolver: vi.fn().mockResolvedValue({ rule: { kind: 'all' } }),
    })) as any);
    const prisma = makePrisma({});
    const svc = createTeamShareService(prisma);
    expect(await svc.hasRelationWriteAccess({ userId: 'user_finance', roles: ['finance'] } as any, 'REL__ANY')).toBe(true);
  });

  it('resolveVisibleRelationIds = followedBy ∪ teamGranted（订单 L2 换锚数据源）', async () => {
    const prisma = makePrisma({
      relationFindFirst: vi.fn().mockResolvedValue(null),
      teamMemberFindMany: vi.fn().mockResolvedValue([{ teamId: 'team_1' }]),
      grantFindMany: vi.fn().mockResolvedValue([{ entityId: 'REL__TEAM' }]),
    });
    // relation.findMany 返回本人跟进的客户
    (prisma.relation as any).findMany = vi.fn().mockResolvedValue([{ id: 'REL__MINE' }]);
    const svc = createTeamShareService(prisma);
    const ids = await svc.resolveVisibleRelationIds(SALES);
    expect(ids.sort()).toEqual(['REL__MINE', 'REL__TEAM'].sort());
  });
});

describe('W173 P0-1: listTeamGrants companyId scoping and pagination cap', () => {
  it('scopes by companyId, caps take (default 100, max 500), and fails closed on null/empty companyId', async () => {
    const grantFindMany = vi.fn().mockResolvedValue([]);
    const prisma = makePrisma({ grantFindMany });
    const svc = createTeamShareService(prisma);

    await svc.listTeamGrants('team_1', true, { companyId: 'co-a' });
    expect(grantFindMany).toHaveBeenLastCalledWith({
      where: { teamId: 'team_1', revokedAt: null, team: { department: { companyId: 'co-a' } } },
      orderBy: { grantedAt: 'desc' },
      take: 100,
    });

    await runWithCompanyContext('co-ctx', () => svc.listTeamGrants('team_1', false, { limit: 9999 }));
    expect(grantFindMany).toHaveBeenLastCalledWith({
      where: { teamId: 'team_1', team: { department: { companyId: 'co-ctx' } } },
      orderBy: { grantedAt: 'desc' },
      take: 500,
    });

    await svc.listTeamGrants('team_1', false, { companyId: 'co-a', limit: 25 });
    expect(grantFindMany).toHaveBeenLastCalledWith({
      where: { teamId: 'team_1', team: { department: { companyId: 'co-a' } } },
      orderBy: { grantedAt: 'desc' },
      take: 25,
    });

    grantFindMany.mockClear();
    expect(await runWithCompanyContext(null, () => svc.listTeamGrants('team_1'))).toEqual([]);
    expect(await svc.listTeamGrants('team_1', false, { companyId: null })).toEqual([]);
    expect(await svc.listTeamGrants('team_1', false, { companyId: '' })).toEqual([]);
    expect(await svc.listTeamGrants('team_1', false, { companyId: '   ' })).toEqual([]);
    expect(grantFindMany).not.toHaveBeenCalled();
  });
});
