/**
 * relationServiceV2 单测
 * 覆盖：listRelations/getRelation/createRelation/updateRelation/deleteRelation
 *       + getSalesFunnel/changeStage/get360View/batchChangeStage
 *       + 行级权限 scope + 字典校验 + 配置默认值
 */
import { describe, expect, it, vi, beforeEach } from 'vitest';

// ── mock 依赖 ──
vi.mock('../../auth/permissionService', () => ({
  createPermissionService: vi.fn(() => ({
    getDataScopeResolver: vi.fn().mockResolvedValue({ rule: { kind: 'all' }, allowedDepartmentIds: [], allowedUserIds: [] }),
  })),
}));

vi.mock('../../sequence/sequenceService', () => ({
  createSequenceService: vi.fn(() => ({
    nextNumber: vi.fn().mockResolvedValue('CUS-00001'),
  })),
}));

vi.mock('../../dictionaries/dataDictionaryService', () => ({
  getDataDictionaryService: vi.fn(() => ({
    getEntries: vi.fn().mockResolvedValue([]),
  })),
}));

vi.mock('../../config/systemConfigService', () => ({
  getSystemConfigService: vi.fn(() => ({
    getString: vi.fn().mockResolvedValue('CNY'),
  })),
}));

vi.mock('../../lib/logger', () => ({
  logger: { info: vi.fn(), error: vi.fn(), warn: vi.fn() },
}));

// mock relationMutationService 的纯函数
vi.mock('../relationMutationService', () => ({
  toRelationDbPayload: vi.fn((input: any) => ({ ...input, id: input.id || `REL-${Date.now()}` })),
  toRelationUpdatePayload: vi.fn((input: any) => ({ ...input })),
  serializeRelation: vi.fn((row: any) => {
    const out: any = { ...row };
    for (const k of Object.keys(out)) {
      if (typeof out[k] === 'bigint') out[k] = Number(out[k]);
    }
    return out;
  }),
  VALID_RELATION_CATEGORIES: new Set(['Customer', 'Supplier', 'Agent', 'Partner', 'Government', 'Internal', 'Other']),
}));

import { createRelationServiceV2 } from '../relationServiceV2';
import { runWithCompanyContext } from '../../auth/requestCompanyContext';

// ── helpers ──
function dec(v: number | string) {
  return { toString: () => String(v), toNumber: () => Number(v) };
}

const ACTOR = { userId: 'user_1', departmentIds: ['dept_1'], role: 'admin' } as any;

function makeRelation(overrides: any = {}) {
  return {
    id: 'REL__1',
    code: 'CUS-00001',
    name: 'Peerless',
    category: 'Customer',
    stage: 'Customer',
    tier: 'A',
    isOrganization: true,
    ownerId: 'user_1',
    departmentId: 'dept_1',
    deletedAt: null,
    createdAt: BigInt(0),
    updatedAt: BigInt(0),
    salesRepIds: ['user_1'],
    ...overrides,
  };
}

function makePrisma(overrides: {
  findMany?: any;
  count?: any;
  findFirst?: any;
  create?: any;
  upsert?: any;
  update?: any;
  updateMany?: any;
  teamMemberFindMany?: any;
  teamGrantFindMany?: any;
} = {}) {
  const prisma: any = {
    relation: {
      findMany: overrides.findMany ?? vi.fn().mockResolvedValue([makeRelation()]),
      count: overrides.count ?? vi.fn().mockResolvedValue(1),
      findFirst: overrides.findFirst ?? vi.fn().mockResolvedValue(makeRelation()),
      create: overrides.create ?? vi.fn().mockImplementation(async ({ data }: any) => ({ ...data })),
      upsert: overrides.upsert ?? vi.fn().mockImplementation(async ({ where, create }: any) => ({ ...create, id: where.id })),
      update: overrides.update ?? vi.fn().mockImplementation(async ({ where, data }: any) => ({ id: where.id, ...data })),
      updateMany: overrides.updateMany ?? vi.fn().mockResolvedValue({ count: 1 }),
    },
    // DR-042 小组共享依赖模型（默认：不在任何组、无授权）
    teamMember: {
      findMany: overrides.teamMemberFindMany ?? vi.fn().mockResolvedValue([]),
      findFirst: vi.fn().mockResolvedValue(null),
    },
    team: {
      findUnique: vi.fn().mockResolvedValue(null),
      findFirst: vi.fn().mockResolvedValue(null),
      update: vi.fn().mockResolvedValue({}),
    },
    teamDataGrant: {
      findMany: overrides.teamGrantFindMany ?? vi.fn().mockResolvedValue([]),
      findFirst: vi.fn().mockResolvedValue(null),
      findUnique: vi.fn().mockResolvedValue(null),
      upsert: vi.fn().mockResolvedValue({}),
      update: vi.fn().mockResolvedValue({}),
      updateMany: vi.fn().mockResolvedValue({ count: 0 }),
    },
    creditLimit: {
      findMany: vi.fn().mockResolvedValue([]),
      updateMany: vi.fn().mockResolvedValue({ count: 0 }),
    },
    creditLimitHistory: {
      create: vi.fn().mockResolvedValue({}),
    },
    auditLog: { create: vi.fn().mockResolvedValue({}) },
    order: { findMany: vi.fn().mockResolvedValue([]) },
    invoice: { findMany: vi.fn().mockResolvedValue([]) },
    paymentVoucher: { findMany: vi.fn().mockResolvedValue([]) },
  };
  prisma.$transaction = vi.fn(async (fn: any) => fn(prisma));
  return prisma;
}

beforeEach(() => { vi.clearAllMocks(); });

// ═══════════════════════════════════════════════════════════════
// listRelations
// ═══════════════════════════════════════════════════════════════

describe('listRelations 客户列表', () => {
  it('成功返回分页列表', async () => {
    const prisma = makePrisma();
    const svc = createRelationServiceV2(prisma);
    const r = await svc.listRelations(ACTOR, { limit: 10, offset: 0 });
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.data.items).toHaveLength(1);
      expect(r.data.total).toBe(1);
    }
  });

  it('筛选条件透传（search 收口到 where.AND，不污染顶层 OR）', async () => {
    const prisma = makePrisma();
    const svc = createRelationServiceV2(prisma);
    await svc.listRelations(ACTOR, { category: 'Customer', stage: 'Lead', tier: 'A', search: 'Peerless' });
    const where = prisma.relation.findMany.mock.calls[0][0].where;
    expect(where.category).toBe('Customer');
    expect(where.stage).toBe('Lead');
    expect(where.tier).toBe('A');
    expect(where.OR).toBeUndefined();
    expect(where.AND).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          OR: expect.arrayContaining([{ name: { contains: 'Peerless', mode: 'insensitive' } }]),
        }),
      ]),
    );
  });

  it('P0-1 回归：非全权角色携带 search 时 scopeWhere 与 search 经 where.AND 组合（杜绝 confidential 旁路）', async () => {
    vi.mocked(createPermissionService).mockImplementationOnce((() => ({
      getDataScopeResolver: vi.fn().mockResolvedValue({
        rule: { kind: 'all', write: 'self' },
        allowedDepartmentIds: [],
        allowedUserIds: [],
      }),
    })) as any);
    const prisma = makePrisma();
    const svc = createRelationServiceV2(prisma);
    await svc.listRelations({ userId: 'sales_1', departmentIds: ['dept_1'], role: 'sales' } as any, { search: 'Secret' });
    const where = prisma.relation.findMany.mock.calls[0][0].where;
    expect(where.OR).toBeUndefined();
    expect(Array.isArray(where.AND)).toBe(true);
    expect(where.AND).toHaveLength(2);
    expect(where.AND[0].OR.some((p: any) => p.sensitivity === 'normal')).toBe(true);
    expect(where.AND[0].OR.some((p: any) => p.AND?.[0]?.sensitivity === 'confidential')).toBe(true);
    expect(where.AND[1].OR.some((p: any) => p.name?.contains === 'Secret')).toBe(true);
  });

  it('P1-8 回归：同时传 teamId 与 bizScope=mine 时通过 where.AND 求交而非互相覆盖 where.id', async () => {
    vi.mocked(createPermissionService).mockImplementationOnce((() => ({
      getDataScopeResolver: vi.fn().mockResolvedValue({
        rule: { kind: 'all', write: 'self' },
        allowedDepartmentIds: [],
        allowedUserIds: [],
      }),
    })) as any);
    const prisma = makePrisma({
      findMany: vi.fn().mockImplementation(async (args: any) => {
        if (args.select?.id) return [{ id: 'REL_MINE' }, { id: 'REL_SHARED' }];
        return [makeRelation({ id: 'REL_SHARED' })];
      }),
      teamGrantFindMany: vi.fn().mockResolvedValue([{ entityId: 'REL_SHARED' }, { entityId: 'REL_TEAM_ONLY' }]),
    });
    const svc = createRelationServiceV2(prisma);
    await svc.listRelations({ userId: 'sales_1', departmentIds: ['dept_1'], role: 'sales' } as any, {
      teamId: 'team_1',
      bizScope: 'mine',
    });
    const listCall = prisma.relation.findMany.mock.calls.find((c: any) => !c[0].select?.id);
    const where = listCall[0].where;
    expect(prisma.teamDataGrant.findMany).toHaveBeenCalledWith({
      where: { teamId: 'team_1', entityType: 'relation', revokedAt: null, team: { deletedAt: null, status: 'active' } },
      select: { entityId: true },
      orderBy: [{ grantedAt: 'desc' }, { id: 'asc' }],
      take: 5000,
    });
    expect(where.id).toBeUndefined();
    expect(where.AND).toEqual(
      expect.arrayContaining([
        { id: { in: ['REL_SHARED', 'REL_TEAM_ONLY'] } },
        { id: { in: ['REL_MINE', 'REL_SHARED'] } },
      ]),
    );
  });

  it('W163 R2: teamId filter scopes by department.companyId and fails closed on null/empty companyId', async () => {
    const grantFindMany = vi.fn().mockResolvedValue([{ entityId: 'REL_CO1' }]);
    const relationFindMany = vi.fn().mockResolvedValue([makeRelation({ id: 'REL_CO1' })]);
    const prisma = makePrisma({ findMany: relationFindMany, teamGrantFindMany: grantFindMany });
    const svc = createRelationServiceV2(prisma);

    const co1Res = await runWithCompanyContext('co-1', () => svc.listRelations(ACTOR, { teamId: 'team_1' }));
    expect(co1Res.ok).toBe(true);
    expect(grantFindMany).toHaveBeenCalledWith({
      where: {
        teamId: 'team_1',
        entityType: 'relation',
        revokedAt: null,
        team: { deletedAt: null, status: 'active', department: { companyId: 'co-1' } },
      },
      select: { entityId: true },
      orderBy: [{ grantedAt: 'desc' }, { id: 'asc' }],
      take: 5000,
    });

    grantFindMany.mockClear();
    relationFindMany.mockClear();
    for (const emptyCompany of [null, ''] as const) {
      const res = await runWithCompanyContext(emptyCompany, () => svc.listRelations(ACTOR, { teamId: 'team_1', limit: 20, offset: 5 }));
      expect(res).toEqual({
        ok: true,
        data: { items: [], total: 0, limit: 20, offset: 5, hasMore: false },
      });
    }
    expect(grantFindMany).not.toHaveBeenCalled();
    expect(relationFindMany).not.toHaveBeenCalled();
  });
});

// ═══════════════════════════════════════════════════════════════
// getRelation
// ═══════════════════════════════════════════════════════════════

describe('getRelation 客户详情', () => {
  it('存在 → 返回数据', async () => {
    const prisma = makePrisma();
    const svc = createRelationServiceV2(prisma);
    const r = await svc.getRelation(ACTOR, 'REL__1');
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.data.id).toBe('REL__1');
  });

  it('不存在 → NOT_FOUND', async () => {
    const prisma = makePrisma({ findFirst: vi.fn().mockResolvedValue(null) });
    const svc = createRelationServiceV2(prisma);
    const r = await svc.getRelation(ACTOR, 'NOPE');
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error.code).toBe('NOT_FOUND');
  });
});

// ═══════════════════════════════════════════════════════════════
// createRelation
// ═══════════════════════════════════════════════════════════════

describe('createRelation 创建客户', () => {
  it('未登录 → UNAUTHORIZED', async () => {
    const prisma = makePrisma();
    const svc = createRelationServiceV2(prisma);
    const r = await svc.createRelation(null, { name: 'Test', category: 'Customer' });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error.code).toBe('UNAUTHORIZED');
  });

  it('name 为空 → VALIDATION_FAILED', async () => {
    const prisma = makePrisma();
    const svc = createRelationServiceV2(prisma);
    const r = await svc.createRelation(ACTOR, { name: '', category: 'Customer' });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error.code).toBe('VALIDATION_FAILED');
  });

  it('非法 category → VALIDATION_FAILED', async () => {
    const prisma = makePrisma();
    const svc = createRelationServiceV2(prisma);
    const r = await svc.createRelation(ACTOR, { name: 'Test', category: 'InvalidCategory' });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error.code).toBe('VALIDATION_FAILED');
  });

  it('成功创建 Customer（自动编号 CUS-00001 + ownerId 自动填充 + relation.create）', async () => {
    const prisma = makePrisma();
    const svc = createRelationServiceV2(prisma);
    const r = await svc.createRelation(ACTOR, { name: 'Peerless', category: 'Customer' });
    expect(r.ok).toBe(true);
    expect(prisma.relation.create).toHaveBeenCalledTimes(1);
    expect(prisma.relation.upsert).not.toHaveBeenCalled();
    const createCall = prisma.relation.create.mock.calls[0][0];
    expect(createCall.data.code).toBe('CUS-00001');
    expect(createCall.data.ownerId).toBe('user_1');
    expect(createCall.data.stage).toBe('Customer');
    expect(createCall.data.id).toMatch(/^REL-\d+-[0-9a-f]{12}$/);
  });

  it('P0-3 回归：忽略调用方传入的 id，强制服务端生成新 ID 且绝不 upsert 覆盖既有客户', async () => {
    const prisma = makePrisma();
    const svc = createRelationServiceV2(prisma);
    const r = await svc.createRelation(ACTOR, { id: 'REL__VICTIM', name: 'Attacker', category: 'Customer' } as any);
    expect(r.ok).toBe(true);
    expect(prisma.relation.upsert).not.toHaveBeenCalled();
    expect(prisma.relation.create).toHaveBeenCalledTimes(1);
    const createdId = prisma.relation.create.mock.calls[0][0].data.id;
    expect(createdId).not.toBe('REL__VICTIM');
    expect(createdId).toMatch(/^REL-\d+-[0-9a-f]{12}$/);
  });

  it('Supplier 类型生成 supplier 编号', async () => {
    const prisma = makePrisma();
    const svc = createRelationServiceV2(prisma);
    await svc.createRelation(ACTOR, { name: 'Factory A', category: 'Supplier' });
    const createCall = prisma.relation.create.mock.calls[0][0];
    // seqType='supplier'，nextNumber mock 返回 CUS-00001（共用 mock，实际编号由 sequenceService 决定）
    expect(createCall.data.code).toBeTruthy();
  });
});

// ═══════════════════════════════════════════════════════════════
// updateRelation
// ═══════════════════════════════════════════════════════════════

describe('updateRelation 更新客户', () => {
  it('未登录 → UNAUTHORIZED', async () => {
    const prisma = makePrisma();
    const svc = createRelationServiceV2(prisma);
    const r = await svc.updateRelation(null, 'REL__1', { stage: 'Key' });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error.code).toBe('UNAUTHORIZED');
  });

  it('不存在 → NOT_FOUND', async () => {
    const prisma = makePrisma({ findFirst: vi.fn().mockResolvedValue(null) });
    const svc = createRelationServiceV2(prisma);
    const r = await svc.updateRelation(ACTOR, 'NOPE', { stage: 'Key' });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error.code).toBe('NOT_FOUND');
  });

  it('成功更新 stage/tier', async () => {
    const prisma = makePrisma();
    const svc = createRelationServiceV2(prisma);
    const r = await svc.updateRelation(ACTOR, 'REL__1', { stage: 'Key', tier: 'S' });
    expect(r.ok).toBe(true);
    const updateCall = prisma.relation.updateMany.mock.calls[0][0];
    expect(updateCall.where).toMatchObject({ id: 'REL__1', deletedAt: null });
    expect(updateCall.data.stage).toBe('Key');
    expect(updateCall.data.tier).toBe('S');
  });

  it('成功更新 reportsToId（组织架构拖拽汇报线持久化 A2）', async () => {
    const prisma = makePrisma();
    const svc = createRelationServiceV2(prisma);
    const r = await svc.updateRelation(ACTOR, 'REL__1', { reportsToId: 'REL__BOSS' });
    expect(r.ok).toBe(true);
    const updateCall = prisma.relation.updateMany.mock.calls[0][0];
    expect(updateCall.where).toMatchObject({ id: 'REL__1', deletedAt: null });
    expect(updateCall.data.reportsToId).toBe('REL__BOSS');
  });

  it('reportsToId 置 null（拖到组织根清空汇报线）', async () => {
    const prisma = makePrisma();
    const svc = createRelationServiceV2(prisma);
    const r = await svc.updateRelation(ACTOR, 'REL__1', { reportsToId: null });
    expect(r.ok).toBe(true);
    const updateCall = prisma.relation.updateMany.mock.calls[0][0];
    expect(updateCall.where).toMatchObject({ id: 'REL__1', deletedAt: null });
    expect(updateCall.data.reportsToId).toBeNull();
  });
});

// ═══════════════════════════════════════════════════════════════
// deleteRelation
// ═══════════════════════════════════════════════════════════════

describe('deleteRelation 软删除客户', () => {
  it('未登录 → UNAUTHORIZED', async () => {
    const prisma = makePrisma();
    const svc = createRelationServiceV2(prisma);
    const r = await svc.deleteRelation(null, 'REL__1');
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error.code).toBe('UNAUTHORIZED');
  });

  it('不存在 → NOT_FOUND', async () => {
    const prisma = makePrisma({ findFirst: vi.fn().mockResolvedValue(null) });
    const svc = createRelationServiceV2(prisma);
    const r = await svc.deleteRelation(ACTOR, 'NOPE');
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error.code).toBe('NOT_FOUND');
  });

  it('成功 → 事务内条件软删并落库 deletedAt', async () => {
    const prisma = makePrisma({ findMany: vi.fn().mockResolvedValue([]) });
    const svc = createRelationServiceV2(prisma);
    const r = await svc.deleteRelation(ACTOR, 'REL__1');
    expect(r.ok).toBe(true);
    expect(prisma.$transaction).toHaveBeenCalledTimes(1);
    const parentDelCall = prisma.relation.updateMany.mock.calls[0][0];
    expect(parentDelCall.where).toMatchObject({ id: 'REL__1', deletedAt: null });
    expect(parentDelCall.data.deletedAt).toBeDefined();
    if (r.ok) expect(r.data.cascadedContactIds).toEqual([]);
  });

  it('组织删除 → 事务内级联软删子联系人并返回实际级联的 cascadedContactIds', async () => {
    // A7 + P1-9：组织删除与子联系人级联同事务，仅级联未删除且在写 scope 内的子记录
    const prisma = makePrisma({
      updateMany: vi.fn()
        .mockResolvedValueOnce({ count: 1 })
        .mockResolvedValueOnce({ count: 2 }),
      findMany: vi.fn()
        .mockResolvedValueOnce([{ id: 'C1' }, { id: 'C2' }])
        .mockResolvedValueOnce([{ id: 'C1' }, { id: 'C2' }]),
    });
    const svc = createRelationServiceV2(prisma);
    const r = await svc.deleteRelation(ACTOR, 'REL__ORG');
    expect(r.ok).toBe(true);
    expect(prisma.$transaction).toHaveBeenCalledTimes(1);
    const findChildrenWhere = prisma.relation.findMany.mock.calls[0][0].where;
    expect(findChildrenWhere).toMatchObject({ parentId: 'REL__ORG', deletedAt: null });
    const cascadeCall = prisma.relation.updateMany.mock.calls[1][0];
    expect(cascadeCall.where.parentId).toBe('REL__ORG');
    expect(cascadeCall.where.deletedAt).toBeNull();
    expect(cascadeCall.where.id).toEqual({ in: ['C1', 'C2'] });
    expect(cascadeCall.data.deletedAt).toBeDefined();
    const actualWhere = prisma.relation.findMany.mock.calls[1][0].where;
    expect(actualWhere.deletedAt).toBe(cascadeCall.data.deletedAt);
    if (r.ok) expect(r.data.cascadedContactIds).toEqual(['C1', 'C2']);
  });

  it('P1-9 回归：父记录并发已被删除（count=0）→ 不级联子联系人且返回 NOT_FOUND', async () => {
    const prisma = makePrisma({
      updateMany: vi.fn().mockResolvedValueOnce({ count: 0 }),
    });
    const svc = createRelationServiceV2(prisma);
    const r = await svc.deleteRelation(ACTOR, 'REL__ORG');
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error.code).toBe('NOT_FOUND');
    expect(prisma.relation.updateMany).toHaveBeenCalledTimes(1);
    expect(prisma.relation.findMany).not.toHaveBeenCalled();
  });
});

// ═══════════════════════════════════════════════════════════════
// getSalesFunnel
// ═══════════════════════════════════════════════════════════════

describe('getSalesFunnel 销售漏斗聚合', () => {
  it('按 stage 分组 count', async () => {
    const prisma = makePrisma({
      findMany: vi.fn().mockResolvedValue([
        { stage: 'Lead' }, { stage: 'Lead' }, { stage: 'Customer' }, { stage: 'Key' },
      ]),
    });
    const svc = createRelationServiceV2(prisma);
    const r = await svc.getSalesFunnel(ACTOR, { category: 'Customer' });
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.data.total).toBe(4);
      const lead = r.data.stages.find((s: any) => s.stage === 'Lead');
      expect(lead.count).toBe(2);
    }
  });

  it('tier 筛选透传', async () => {
    const prisma = makePrisma({ findMany: vi.fn().mockResolvedValue([]) });
    const svc = createRelationServiceV2(prisma);
    await svc.getSalesFunnel(ACTOR, { category: 'Customer', tier: 'A' });
    const where = prisma.relation.findMany.mock.calls[0][0].where;
    expect(where.tier).toBe('A');
    expect(where.category).toBe('Customer');
  });
});

// ═══════════════════════════════════════════════════════════════
// changeStage
// ═══════════════════════════════════════════════════════════════

describe('changeStage 单个阶段变更', () => {
  it('未登录 → UNAUTHORIZED', async () => {
    const prisma = makePrisma();
    const svc = createRelationServiceV2(prisma);
    const r = await svc.changeStage(null, 'REL__1', 'Key');
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error.code).toBe('UNAUTHORIZED');
  });

  it('不存在 → NOT_FOUND', async () => {
    const prisma = makePrisma({ findFirst: vi.fn().mockResolvedValue(null) });
    const svc = createRelationServiceV2(prisma);
    const r = await svc.changeStage(ACTOR, 'NOPE', 'Key');
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error.code).toBe('NOT_FOUND');
  });

  it('成功 → stage + lastInteraction 更新', async () => {
    const prisma = makePrisma();
    const svc = createRelationServiceV2(prisma);
    const r = await svc.changeStage(ACTOR, 'REL__1', 'Key');
    expect(r.ok).toBe(true);
    const updateCall = prisma.relation.updateMany.mock.calls[0]?.[0] ?? prisma.relation.update.mock.calls[0]?.[0];
    expect(updateCall).toBeDefined();
    expect(updateCall.data.stage).toBe('Key');
    expect(updateCall.data.lastInteraction).toBeDefined();
  });
});

// ═══════════════════════════════════════════════════════════════
// get360View
// ═══════════════════════════════════════════════════════════════

describe('get360View 360°客户视图', () => {
  it('不存在 → NOT_FOUND', async () => {
    const prisma = makePrisma({ findFirst: vi.fn().mockResolvedValue(null) });
    const svc = createRelationServiceV2(prisma);
    const r = await svc.get360View(ACTOR, 'NOPE');
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error.code).toBe('NOT_FOUND');
  });

  it('成功聚合跨域数据（include 使用 status=Active，子表剥离出 relation，Date/Array/Decimal 安全序列化）', async () => {
    const createdAt = new Date('2026-08-01T00:00:00.000Z');
    const prisma = makePrisma();
    prisma.relation.findFirst.mockResolvedValue({
      ...makeRelation({ createdAt, creditLimit: dec(50000), salesRepIds: ['user_1'], preferences: { lang: 'zh' } }),
      contacts: [{ id: 'CON__1', isPrimary: true, name: 'John' }],
      creditLimits: [{ id: 'CL__1', status: 'Active', limitAmount: dec(50000) }],
      followUpRecords: [{ id: 'FU__1', followUpAt: '2026-08-01', nextFollowUpAt: null }],
      opportunities: [{ id: 'OPP__1', stage: 'Proposal' }],
      customerTiers: [{ id: 'CT__1', status: 'Active', tier: 'A' }],
      factoryProfile: null,
    });
    prisma.order.findMany.mockResolvedValue([
      { id: 'ORD__1', code: 'SO-1', status: 'Confirmed', quoteAmount: dec(10000) },
    ]);
    prisma.invoice.findMany.mockResolvedValue([
      { id: 'INV__1', type: 'Receivable', amount: dec(5000), currency: 'USD' },
    ]);
    prisma.paymentVoucher.findMany.mockResolvedValue([
      { id: 'PAY__1', type: 'Receipt', amount: dec(3000), currency: 'USD' },
    ]);
    const svc = createRelationServiceV2(prisma);
    const r = await svc.get360View(ACTOR, 'REL__1');
    // P1-6：creditLimits 过滤状态必须为 'Active'（大写）
    expect(prisma.relation.findFirst.mock.calls[0][0].include.creditLimits.where).toMatchObject({
      deletedAt: null,
      status: 'Active',
    });
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.data.relation).toBeDefined();
      // P0-2：include 子表不得残留于 relation 对象
      for (const k of ['contacts', 'creditLimits', 'followUpRecords', 'opportunities', 'customerTiers', 'factoryProfile']) {
        expect(r.data.relation[k]).toBeUndefined();
      }
      // P1-7：Date → ISO 字符串，Array/PlainObject 保持完整，Decimal/BigInt → number
      expect(r.data.relation.createdAt).toBe('2026-08-01T00:00:00.000Z');
      expect(r.data.relation.salesRepIds).toEqual(['user_1']);
      expect(r.data.relation.preferences).toEqual({ lang: 'zh' });
      expect(r.data.relation.creditLimit).toBe(50000);
      expect(r.data.orders[0].quoteAmount).toBe(10000);
      expect(r.data.contacts).toHaveLength(1);
      expect(r.data.orders).toHaveLength(1);
      expect(r.data.summary.orderCount).toBe(1);
      expect(r.data.summary.arTotal).toBe(5000);
      expect(r.data.summary.receiptTotal).toBe(3000);
      expect(r.data.summary.outstanding).toBe(2000);
    }
  });

  it('P0-2 回归：bizVisible=false 时剥离 relation 上全部子表并遮罩 creditLimit 为 null', async () => {
    vi.mocked(createPermissionService).mockImplementation(() => ({
      getDataScopeResolver: vi.fn().mockResolvedValue({
        rule: { kind: 'all', write: 'self' },
        allowedDepartmentIds: [],
        allowedUserIds: [],
      }),
    }) as any);
    const prisma = makePrisma();
    prisma.relation.findFirst.mockResolvedValue({
      ...makeRelation({
        id: 'REL__OTHER',
        ownerId: 'other_user',
        salesRepIds: ['other_user'],
        sensitivity: 'normal',
        creditLimit: dec(99999),
      }),
      contacts: [{ id: 'CON__SECRET', name: 'Hidden' }],
      creditLimits: [{ id: 'CL__SECRET', status: 'Active', totalLimit: dec(99999) }],
      followUpRecords: [{ id: 'FU__SECRET' }],
      opportunities: [{ id: 'OPP__SECRET', stage: 'Proposal' }],
      customerTiers: [{ id: 'CT__SECRET', tier: 'S' }],
      factoryProfile: { id: 'FP__SECRET' },
    });
    const svc = createRelationServiceV2(prisma);
    const r = await svc.get360View({ userId: 'sales_viewer', departmentIds: ['dept_2'], role: 'sales' } as any, 'REL__OTHER');
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.data.bizVisible).toBe(false);
      expect(r.data.relation.creditLimit).toBeNull();
      for (const k of ['contacts', 'creditLimits', 'followUpRecords', 'opportunities', 'customerTiers', 'factoryProfile']) {
        expect(r.data.relation[k]).toBeUndefined();
      }
      expect(r.data.contacts).toEqual([]);
      expect(r.data.creditLimit).toBeNull();
      expect(r.data.customerTier).toBeNull();
      expect(r.data.factoryProfile).toBeNull();
      expect(r.data.recentFollowUps).toEqual([]);
      expect(r.data.recentOpportunities).toEqual([]);
      expect(r.data.summary).toBeNull();
    }
  });
});

// ═══════════════════════════════════════════════════════════════
// batchChangeStage
// ═══════════════════════════════════════════════════════════════

describe('batchChangeStage 批量阶段变更', () => {
  it('未登录 → UNAUTHORIZED', async () => {
    const prisma = makePrisma();
    const svc = createRelationServiceV2(prisma);
    const r = await svc.batchChangeStage(null, ['REL__1'], 'Key');
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error.code).toBe('UNAUTHORIZED');
  });

  it('全部成功 → updated=3, failed=0', async () => {
    const prisma = makePrisma();
    const svc = createRelationServiceV2(prisma);
    const r = await svc.batchChangeStage(ACTOR, ['REL__1', 'REL__2', 'REL__3'], 'Key');
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.data.updated).toBe(3);
      expect(r.data.failed).toBe(0);
    }
  });

  it('部分不存在 → updated=1, failed=2', async () => {
    const prisma = makePrisma({
      findFirst: vi.fn()
        .mockResolvedValueOnce(makeRelation({ id: 'REL__1' }))
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce(null),
    });
    const svc = createRelationServiceV2(prisma);
    const r = await svc.batchChangeStage(ACTOR, ['REL__1', 'REL__2', 'REL__3'], 'Key');
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.data.updated).toBe(1);
      expect(r.data.failed).toBe(2);
    }
  });
});

// ═══════════════════════════════════════════════════════════════
// DR-042 小组数据共享（设计真源：docs/design/03-业务规则/小组与业务数据共享.md v2）
// ═══════════════════════════════════════════════════════════════

import { createPermissionService } from '../../auth/permissionService';
import { __clearTeamShareCacheForTests } from '../../teams/teamShareService';

describe('DR-042 buildScopeWhere 读/写 scope 分离', () => {
  beforeEach(() => { __clearTeamShareCacheForTests(); });

  function useDepartmentRule() {
    vi.mocked(createPermissionService).mockImplementation((() => ({
      getDataScopeResolver: vi.fn().mockResolvedValue({
        rule: { kind: 'department', own: true },
        allowedDepartmentIds: ['dept_1'],
        allowedUserIds: ['user_1'],
      }),
    })) as any);
  }

  function useAllRule() {
    vi.mocked(createPermissionService).mockImplementation((() => ({
      getDataScopeResolver: vi.fn().mockResolvedValue({ rule: { kind: 'all' } }),
    })) as any);
  }

  it('T-33/T-34：读 scope = 图书馆（normal 全查 + confidential 仅跟进人，L1 不消费组授权）', async () => {
    useDepartmentRule();
    const prisma = makePrisma({
      teamMemberFindMany: vi.fn().mockResolvedValue([{ teamId: 'team_1' }]),
      teamGrantFindMany: vi.fn().mockResolvedValue([{ entityId: 'REL__TEAM' }]),
    });
    const svc = createRelationServiceV2(prisma);
    const where = await svc.buildScopeWhere(ACTOR);
    const orParts = (where as any).OR as any[];
    expect(orParts).toBeDefined();
    // normal 全公司可查分支（T-33；sensitivity 非 nullable，db push 已回填）
    expect(orParts.some((p: any) => p.sensitivity === 'normal')).toBe(true);
    // confidential 仅本人维（ownerId ∨ salesRepIds，T-34）
    const confBranch = orParts.find((p: any) => p.AND && p.AND[0]?.sensitivity === 'confidential');
    expect(confBranch).toBeDefined();
    const selfOr = confBranch.AND[1].OR;
    expect(selfOr.some((p: any) => p.ownerId === ACTOR.userId)).toBe(true);
    expect(selfOr.some((p: any) => p.salesRepIds?.has === ACTOR.userId)).toBe(true);
    // v2.2：L1 不再消费组授权——小组维 id-in 分支绝不能出现在档案读 scope
    expect(orParts.some((p: any) => p.id && p.id.in)).toBe(false);
  });

  it('T-40：all+write:self（sales 口径）→ 读图书馆、写本人维（读写分离核心）', async () => {
    vi.mocked(createPermissionService).mockImplementation((() => ({
      getDataScopeResolver: vi.fn().mockResolvedValue({ rule: { kind: 'all', write: 'self' } }),
    })) as any);
    const prisma = makePrisma({});
    const svc = createRelationServiceV2(prisma);
    // 读 = 图书馆口径（非 {}——写侧收窄即非真全权角色）
    const readWhere = await svc.buildScopeWhere(ACTOR);
    expect((readWhere as any).OR).toBeDefined();
    // 写 = 本人维（ownerId ∨ salesRepIds）
    const writeWhere = await svc.buildWriteScopeWhere(ACTOR);
    const orParts = (writeWhere as any).OR as any[];
    expect(orParts.some((p: any) => p.ownerId === ACTOR.userId)).toBe(true);
    expect(orParts.some((p: any) => p.salesRepIds?.has === ACTOR.userId)).toBe(true);
  });

  it('T-19：写 scope 不含小组维（组共享 ≠ 可写，防越权核心）', async () => {
    useDepartmentRule();
    const prisma = makePrisma({
      teamMemberFindMany: vi.fn().mockResolvedValue([{ teamId: 'team_1' }]),
      teamGrantFindMany: vi.fn().mockResolvedValue([{ entityId: 'REL__TEAM' }]),
    });
    const svc = createRelationServiceV2(prisma);
    const where = await svc.buildWriteScopeWhere(ACTOR);
    const orParts = (where as any).OR as any[] | undefined;
    // 小组维 id-in 分支绝不能出现在写 scope
    const hasTeamBranch = orParts?.some((p: any) => p.id && p.id.in) ?? false;
    expect(hasTeamBranch).toBe(false);
  });

  it('T-11：all 规则下小组维透明（无过滤，财务/QC 可见性不变）', async () => {
    useAllRule();
    const prisma = makePrisma({
      teamMemberFindMany: vi.fn().mockResolvedValue([{ teamId: 'team_1' }]),
      teamGrantFindMany: vi.fn().mockResolvedValue([{ entityId: 'REL__TEAM' }]),
    });
    const svc = createRelationServiceV2(prisma);
    const where = await svc.buildScopeWhere(ACTOR);
    expect(where).toEqual({}); // 无过滤
  });

  it('T-19 场景：仅组共享可见的实体 → updateRelation 拒绝（NOT_FOUND）', async () => {
    useDepartmentRule();
    // relation.findFirst 模拟：写 scope（部门维）查不到 REL__TEAM → findFirst 返回 null
    const prisma = makePrisma({
      findFirst: vi.fn().mockResolvedValue(null),
      teamMemberFindMany: vi.fn().mockResolvedValue([{ teamId: 'team_1' }]),
      teamGrantFindMany: vi.fn().mockResolvedValue([{ entityId: 'REL__TEAM' }]),
    });
    const svc = createRelationServiceV2(prisma);
    const r = await svc.updateRelation(ACTOR, 'REL__TEAM', { stage: 'Key' });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error.code).toBe('NOT_FOUND');
    // 防线断言：写路径 where 的 OR 分支绝不含小组维 id-in（where.id 本身是查询目标，应存在）
    const callWhere = (prisma.relation.findFirst as any).mock.calls[0][0].where;
    const orParts = (callWhere.OR || []) as any[];
    expect(orParts.some((p: any) => p.id && p.id.in)).toBe(false);
  });

  it('§8.2 徽章：列表项携带 teamShares（用户所在组的共享来源）', async () => {
    useAllRule();
    const prisma = makePrisma({
      teamMemberFindMany: vi.fn().mockResolvedValue([{ teamId: 'team_1' }]),
      teamGrantFindMany: vi.fn().mockImplementation(async ({ where }: any) => {
        // getActiveGrantedRelationIds（scope）与 getMyTeamSharesForEntities（徽章）共用 findMany
        if (where?.teamId && !where.entityId) return [{ entityId: 'REL__1' }];
        return [{
          id: 'g_1', entityId: 'REL__1', permission: 'read+followup',
          teamId: 'team_1', grantedBy: 'user_mgr', grantedAt: new Date(),
          team: { id: 'team_1', name: '欧洲市场组' },
        }];
      }),
    });
    const svc = createRelationServiceV2(prisma);
    const r = await svc.listRelations(ACTOR, {});
    expect(r.ok).toBe(true);
    if (r.ok) {
      const item = r.data.items[0];
      expect(item.teamShares).toHaveLength(1);
      expect(item.teamShares[0]).toMatchObject({ teamId: 'team_1', teamName: '欧洲市场组', permission: 'read+followup' });
    }
  });

  it('§8.3 详情：all 规则 → accessMode=owner（全权，v2.1 档位）', async () => {
    useAllRule();
    const prisma = makePrisma({
      teamMemberFindMany: vi.fn().mockResolvedValue([{ teamId: 'team_1' }]),
      teamGrantFindMany: vi.fn().mockImplementation(async ({ where }: any) => {
        if (where?.teamId && !where.entityId) return [{ entityId: 'REL__1' }];
        return [{
          id: 'g_1', entityId: 'REL__1', permission: 'read',
          teamId: 'team_1', grantedBy: 'user_mgr', grantedAt: new Date(),
          team: { id: 'team_1', name: '欧洲市场组' },
        }];
      }),
    });
    const svc = createRelationServiceV2(prisma);
    const r = await svc.getRelation(ACTOR, 'REL__1');
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.data.accessMode).toBe('owner');
      expect(r.data.teamShares).toHaveLength(1);
    }
  });

  it('§8.3 详情：部门外实体 + 组共享 read 档 → accessMode=team-read（T-20 前端门禁依据）', async () => {
    useDepartmentRule();
    const prisma = makePrisma({
      // relation.findFirst：读 scope 命中（返回实体）→ 详情可见；
      // hasRelationWriteAccess 查他人实体（部门维不可写）——salesRepIds 须清空避免误判
      findFirst: vi.fn().mockResolvedValue(makeRelation({ id: 'REL__TEAM', ownerId: 'user_x', departmentId: 'dept_9', salesRepIds: [] })),
      teamMemberFindMany: vi.fn().mockResolvedValue([{ teamId: 'team_1' }]),
      teamGrantFindMany: vi.fn().mockImplementation(async ({ where }: any) => {
        if (where?.teamId && !where.entityId) return [{ entityId: 'REL__TEAM' }];
        if (where?.teamId && where.entityId === 'REL__TEAM') return [{ permission: 'read' }];
        return []; // getEntityTeamShares（详情 chips）兜底
      }),
    });
    (prisma.teamDataGrant.findFirst as any) = vi.fn().mockResolvedValue({ permission: 'read' });
    const svc = createRelationServiceV2(prisma);
    const r = await svc.getRelation(ACTOR, 'REL__TEAM');
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.data.accessMode).toBe('team-read');
  });
});

describe('Wave 61-Fix-A: relationServiceV2 信用额度严格校验与 360 聚合防截断', () => {
  beforeEach(() => {
    vi.mocked(createPermissionService).mockImplementation((() => ({
      getDataScopeResolver: vi.fn().mockResolvedValue({ rule: { kind: 'all' }, allowedDepartmentIds: [], allowedUserIds: [] }),
    })) as any);
  });
  const makeWave61Prisma = () => {
    const existingRel = {
      id: 'rel-w61',
      code: 'CUS-W61',
      name: '测试客户',
      category: 'Customer',
      type: 'Customer',
      ownerId: 'owner-1',
      departmentId: 'dept-1',
      salesRepIds: ['owner-1'],
      creditLimit: 50000,
      sensitivity: 'normal',
      isOrganization: true,
      isPrimary: false,
      parentId: null,
      deletedAt: null,
      contacts: [],
      creditLimits: [{ id: 'cl-1', totalLimit: 50000, usedAmount: 0, status: 'Active' }],
      customerTiers: [],
      factoryProfile: null,
      followUpRecords: [],
      opportunities: [],
    };
    const prisma: any = {
      relation: {
        findFirst: vi.fn().mockResolvedValue(existingRel),
        findUnique: vi.fn().mockResolvedValue(existingRel),
        create: vi.fn().mockImplementation(async ({ data }: any) => data),
        upsert: vi.fn().mockImplementation(async ({ create }: any) => create),
        update: vi.fn().mockImplementation(async ({ data }: any) => ({ ...existingRel, ...data })),
      },
      userAccount: {
        findUnique: vi.fn().mockResolvedValue({
          id: 'owner-1',
          status: 'active',
          deletedAt: null,
          primaryDeptId: 'dept-1',
          roles: [{ departmentId: 'dept-1', role: { id: 'role-super-admin', permissions: [] } }],
        }),
        findMany: vi.fn().mockResolvedValue([{ id: 'owner-1' }]),
      },
      userPermissionOverrides: { findMany: vi.fn().mockResolvedValue([]) },
      companyMember: { findFirst: vi.fn().mockResolvedValue(null) },
      department: { findMany: vi.fn().mockResolvedValue([]), findFirst: vi.fn().mockResolvedValue(null) },
      teamMember: { findMany: vi.fn().mockResolvedValue([]) },
      teamDataGrant: { findFirst: vi.fn().mockResolvedValue(null), findMany: vi.fn().mockResolvedValue([]) },
      dataDictionaryItem: { findFirst: vi.fn().mockResolvedValue(null), findMany: vi.fn().mockResolvedValue([]) },
      systemConfig: { findUnique: vi.fn().mockResolvedValue(null), findFirst: vi.fn().mockResolvedValue(null) },
      sequenceCounter: { upsert: vi.fn().mockResolvedValue({ value: 1 }) },
      creditLimit: {
        findMany: vi.fn().mockResolvedValue([{ id: 'cl-1', relationId: 'rel-w61', totalLimit: 50000, usedAmount: 12000, status: 'Active' }]),
        updateMany: vi.fn().mockResolvedValue({ count: 1 }),
      },
      creditLimitHistory: { create: vi.fn().mockResolvedValue({}) },
      auditLog: { create: vi.fn().mockResolvedValue({}) },
      order: { findMany: vi.fn().mockResolvedValue([]) },
      invoice: {
        findMany: vi.fn().mockResolvedValue([]),
        aggregate: vi.fn().mockResolvedValue({ _sum: { amount: 120000 }, _count: { _all: 60 } }),
      },
      paymentVoucher: {
        findMany: vi.fn().mockResolvedValue([]),
        aggregate: vi.fn().mockResolvedValue({ _sum: { amount: 40000 }, _count: { _all: 55 } }),
      },
    };
    prisma.$transaction = vi.fn(async (fn: any) => fn(prisma));
    return prisma;
  };
  const ownerActor: any = { userId: 'owner-1', roles: ['owner'], permissions: ['*'], departmentIds: ['dept-1'] };

  it('createRelation 与 updateRelation 拒绝 null/空串/非数字/负数 creditLimit，且不触发过期生效额度', async () => {
    const prisma = makeWave61Prisma();
    const svc = createRelationServiceV2(prisma);
    for (const bad of [null, '', 'abc', Number.NaN, -100]) {
      const upd = await svc.updateRelation(ownerActor, 'rel-w61', { creditLimit: bad } as any);
      expect(upd.ok).toBe(false);
      if (!upd.ok) expect(upd.error?.code).toBe('VALIDATION_FAILED');
      const cr = await svc.createRelation(ownerActor, { name: '新客户', category: 'Customer', creditLimit: bad } as any);
      expect(cr.ok).toBe(false);
      if (!cr.ok) expect(cr.error?.code).toBe('VALIDATION_FAILED');
    }
    expect(prisma.creditLimit.updateMany).not.toHaveBeenCalled();
    expect(prisma.relation.update).not.toHaveBeenCalled();
    const okZero = await svc.updateRelation(ownerActor, 'rel-w61', { creditLimit: 0 } as any);
    expect(okZero.ok).toBe(true);
    expect(prisma.creditLimit.updateMany).toHaveBeenCalledTimes(1);
    expect(prisma.creditLimit.updateMany.mock.calls[0][0].where).toMatchObject({
      id: 'cl-1',
      status: 'Active',
      deletedAt: null,
    });
    // P1-9：清零过期生效额度必须同步写 CreditLimitHistory 与 AuditLog
    expect(prisma.creditLimitHistory.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          creditLimitId: 'cl-1',
          relationId: 'rel-w61',
          beforeUsedAmount: 12000,
          afterUsedAmount: 12000,
          delta: 0,
          triggerType: 'credit_limit_expire',
        }),
      }),
    );
    expect(prisma.auditLog.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          action: 'expire_credit_limit',
          targetType: 'CreditLimit',
          targetId: 'cl-1',
          operationType: 'transition',
          fieldPath: 'status',
          beforeValue: 'Active',
          afterValue: 'Expired',
        }),
      }),
    );
  });

  it('P1-9 回归：syncCreditLimitEntity 失败不再静默吞错（updateRelation 返回 ok=false 且脱敏内部异常）', async () => {
    const prisma = makeWave61Prisma();
    prisma.creditLimit.findMany = vi.fn().mockRejectedValue(new Error('CREDIT_SYNC_BOOM'));
    const svc = createRelationServiceV2(prisma);
    const res = await svc.updateRelation(ownerActor, 'rel-w61', { creditLimit: 0 } as any);
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.error?.code).toBe('INTERNAL_ERROR');
      expect(res.error?.message).not.toContain('CREDIT_SYNC_BOOM');
    }
  });

  it('get360View 优先使用 Prisma aggregate 避免 take:50 截断，损坏金额显式标不可用', async () => {
    const prisma = makeWave61Prisma();
    const svc = createRelationServiceV2(prisma);
    const view = await svc.get360View(ownerActor, 'rel-w61');
    expect(view.ok).toBe(true);
    if (view.ok) expect(view.data.summary).toMatchObject({ arTotal: 120000, receiptTotal: 40000, outstanding: 80000 });
    prisma.invoice.aggregate = vi.fn().mockResolvedValue({ _sum: { amount: null }, _count: { _all: 3 } });
    const badView = await svc.get360View(ownerActor, 'rel-w61');
    expect(badView.ok).toBe(true);
    if (badView.ok) expect(badView.data.summary).toMatchObject({ arTotal: null, outstanding: null, financialTotalsUnavailable: true });
  });
});
