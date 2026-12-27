import { describe, expect, it, vi } from 'vitest';
import express from 'express';
import request from 'supertest';
import type { TokenPayload } from '../auth/service';
import { companyDataScope } from './companyLibrary';
import { createMistState, type MistContext } from '../shared/mistWorkspace';
import { agentCommandRisk } from '../shared/mistAgentProposals';
import { transitionOrderStatus } from '../orders/orderLifecycleService';
import { buildOrderWriteScopeWhere } from '../orders/orderService';
import { assertClaimDecisionAuthority } from '../claims/claimApprovalFact';
import { cancelClaimCase } from '../claims/claimCaseService';
import { requirePermission } from '../auth/permissionGuard';
import { authorizeToolAction } from '../agent/toolAuthorization';
import { createMistRouter } from './route';
import { MistApiError } from './errors';
import { createTeamShareService, __clearTeamShareCacheForTests } from '../teams/teamShareService';

const ctx: MistContext = {
  id: () => 'id-1',
  now: '2026-12-20T08:00:00.000Z',
  actorId: 'u-1',
  actorName: '测试',
};

describe('Phase 1B 红队加固回归：离职调岗撤销、Mist 8082 全局守卫、AI 高危门禁与核心状态机', () => {
  it('Track C #3: companyDataScope 按实时 businessAttributes 裁剪残余 memberGroups 业务线范围', async () => {
    const state = createMistState(ctx, 'empty');
    state.memberGroups = [{ userId: 'u-mgr', groups: ['garment', 'fabric'], updatedAt: ctx.now, updatedBy: 'admin' }];
    const db: any = {
      teamMember: { findMany: vi.fn(async () => []) },
      department: { findMany: vi.fn(async () => []) },
    };
    // 调离面料部、仅剩服装业务属性的销售主管：残余 memberGroups 中的 fabric 必须被实时剥离
    const transferredMgr: TokenPayload = {
      userId: 'u-mgr',
      companyId: 'co-1',
      roles: [],
      roleIds: ['role-sales-manager@co-1'],
      permissions: ['orders:read', 'orders:write', 'relations:admin'],
      departmentIds: ['dept-garment'],
      businessAttributes: ['garment_business'],
      globalBusinessScope: false,
      authorizationLoaded: true,
    };
    const scope = await companyDataScope(db, { companyId: 'co-1', state }, transferredMgr);
    expect(scope?.lines).toEqual(['garment']);

    // 调入无业务属性的后勤/行政部门：全部残余业务线必须被剥离
    const transferredAdmin: TokenPayload = {
      ...transferredMgr,
      businessAttributes: [],
    };
    const emptyLineScope = await companyDataScope(db, { companyId: 'co-1', state }, transferredAdmin);
    expect(emptyLineScope?.lines).toBeUndefined();
  });

  it('Track C #2: Mist 8082 GET /market/quotes 与 POST /mcp 对非 Agent JWT 强制实时 currentActor 校验', async () => {
    const currentActor = vi.fn(async () => {
      throw new MistApiError('UNAUTHORIZED', '账号已停用或会话已注销', 401);
    });
    const repo: any = {
      currentActor,
      list: vi.fn(),
    };
    const app = express();
    app.use(express.json());
    app.use('/api/mist', createMistRouter({
      repository: repo,
      authenticate: (req: any, _res, next) => {
        req.actor = { userId: 'u-disabled', companyId: 'co-1', roles: [], permissions: ['orders:read'], departmentIds: [], authorizationLoaded: true };
        next();
      },
      marketStore: { latest: () => ({ fetchedAt: ctx.now, fx: [], materials: [] }), history: () => [] } as any,
    }));

    const quotesRes = await request(app).get('/api/mist/market/quotes');
    expect(quotesRes.status).toBe(401);
    expect(currentActor).toHaveBeenCalledTimes(1);

    const mcpRes = await request(app)
      .post('/api/mist/mcp')
      .set('Accept', 'application/json')
      .send({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} });
    expect(mcpRes.status).toBe(401);
    expect(currentActor).toHaveBeenCalledTimes(2);
  });

  it('Track B #5: 高危 AI 命令（收款导入、收费样开票、正式商业发票签发、客户冻结、供应商停用）一律分级为 high', () => {
    for (const cmd of [
      'finance.importReceipts',
      'sample.request.invoice',
      'fulfillment.documents.issue',
      'market.relation.hold',
      'market.supplier.status',
    ]) {
      expect([cmd, agentCommandRisk(cmd)]).toEqual([cmd, 'high']);
    }
  });

  it('Track C #4: 订单状态机封堵 Alert -> Confirmed 绕过主单审批与 Pending -> Alert 劫持在途主单审批', async () => {
    const alertOrder = { id: 'ord-1', status: 'Alert', deletedAt: null, lines: [] };
    const prismaAlert: any = {
      order: { findUnique: vi.fn(async () => alertOrder) },
      approvalRequest: { findFirst: vi.fn(async () => null) },
      $transaction: async (fn: any) => fn(prismaAlert),
    };
    const bypassRes = await transitionOrderStatus({ prisma: prismaAlert, orderId: 'ord-1', toStatus: 'Confirmed', actorId: 'u-1' });
    expect(bypassRes.ok).toBe(false);
    if (!bypassRes.ok) expect(bypassRes.error.code).toBe('ORDER_MAIN_APPROVAL_REQUIRED');

    const pendingOrder = { id: 'ord-2', status: 'Pending', deletedAt: null, lines: [] };
    const prismaPending: any = {
      order: { findUnique: vi.fn(async () => pendingOrder) },
      approvalRequest: { findFirst: vi.fn(async () => ({ id: 'apr-pending-1' })) },
      $transaction: async (fn: any) => fn(prismaPending),
    };
    const hijackRes = await transitionOrderStatus({ prisma: prismaPending, orderId: 'ord-2', toStatus: 'Alert', actorId: 'u-1' });
    expect(hijackRes.ok).toBe(false);
    if (!hijackRes.ok) expect(hijackRes.error.code).toBe('ORDER_LIFECYCLE_GUARDED');
  });

  it('Track C #5 & #7: 订单写范围排除只读 TeamDataGrant，且团队授权撤销立即清空同组其他成员缓存', async () => {
    __clearTeamShareCacheForTests();
    const prisma: any = {
      userAccount: { findUnique: vi.fn(async () => ({ id: 'u-sales', status: 'active', primaryDeptId: 'd1', primaryDepartment: { companyId: 'co-1' }, roles: [{ roleId: 'role-sales@co-1', departmentId: 'd1', department: { id: 'd1', companyId: 'co-1', status: 'active', metadata: { businessAttributes: ['garment_business'] } }, role: { id: 'role-sales@co-1', permissions: [] } }] })) },
      userPermissionOverrides: { findMany: vi.fn(async () => []) },
      department: { findMany: vi.fn(async () => [{ id: 'd1', parentId: null, companyId: 'co-1', status: 'active' }]) },
      teamMember: {
        findMany: vi.fn(async ({ where }: any) => (where.userId === 'u-member' ? [{ teamId: 't-1' }] : [{ teamId: 't-1' }])),
      },
      teamDataGrant: {
        findMany: vi.fn(async () => [{ entityId: 'rel-shared-readonly' }]),
        findUnique: vi.fn(async () => ({ id: 'g-1', teamId: 't-1', entityType: 'relation', entityId: 'rel-shared-readonly', revokedAt: null })),
        update: vi.fn(async () => ({ id: 'g-1' })),
      },
      relation: {
        findMany: vi.fn(async () => [{ id: 'rel-own' }]),
      },
      team: {
        findUnique: vi.fn(async () => ({ id: 't-1', leaderId: 'u-leader', status: 'active', deletedAt: null, department: { companyId: 'co-1' } })),
        findFirst: vi.fn(async () => ({ id: 't-1', leaderId: 'u-leader', status: 'active', deletedAt: null, department: { companyId: 'co-1' } })),
      },
      auditLog: { create: vi.fn(async () => ({})) },
    };
    const salesActor: TokenPayload = {
      userId: 'u-sales',
      companyId: 'co-1',
      roles: ['sales'],
      roleIds: ['role-sales@co-1'],
      permissions: ['orders:read', 'orders:write'],
      departmentIds: ['d1'],
      authorizationLoaded: true,
    };
    // 写侧范围只包含本人客户 rel-own，不包含只读组共享客户 rel-shared-readonly
    const writeWhere = await buildOrderWriteScopeWhere(prisma, salesActor, { fresh: true });
    expect(JSON.stringify(writeWhere)).toContain('rel-own');
    expect(JSON.stringify(writeWhere)).not.toContain('rel-shared-readonly');

    // 组长撤销授权后，同组其他成员（u-member）的缓存立即失效，重查数据库
    const teamSvc = createTeamShareService(prisma);
    await teamSvc.getActiveGrantedRelationIds('u-member', { companyId: 'co-1' });
    expect(prisma.teamDataGrant.findMany).toHaveBeenCalledTimes(1);
    await teamSvc.getActiveGrantedRelationIds('u-member', { companyId: 'co-1' });
    expect(prisma.teamDataGrant.findMany).toHaveBeenCalledTimes(1); // hit cache

    const leaderActor: TokenPayload = {
      userId: 'u-leader',
      companyId: 'co-1',
      roles: ['admin'],
      roleIds: ['role-admin@co-1'],
      permissions: ['relations:admin'],
      departmentIds: ['d1'],
      authorizationLoaded: true,
    };
    prisma.teamDataGrant.findMany.mockResolvedValueOnce([]);
    const revokeRes = await teamSvc.revokeGrant(leaderActor, 't-1', 'relation', 'rel-shared-readonly', '不再共享');
    expect(revokeRes.ok).toBe(true);
    const afterIds = await teamSvc.getActiveGrantedRelationIds('u-member', { companyId: 'co-1' });
    expect(afterIds).toEqual([]);
    expect(prisma.teamDataGrant.findMany).toHaveBeenCalledTimes(2);
  });

  it('Track C #8: 索赔审批拒绝自批与非 pending 审批单，且禁止撤销已结案（Closed）案件', async () => {
    const disposition = { id: 'disp-1', claimCaseId: 'case-1', status: 'Draft', kind: 'Allowance', amount: 100, currency: 'USD', description: '折让', basis: '质检' };
    const claimCase = { id: 'case-1', status: 'Open', deletedAt: null, code: 'CLM-1', customerRelationId: 'c1', sourceOrderId: 'o1', sourceInvoiceId: 'i1', problem: '瑕疵' };
    const tx: any = {
      claimDisposition: { findUnique: vi.fn(async () => disposition) },
      claimCase: { findUnique: vi.fn(async () => claimCase) },
      company: { count: vi.fn(async () => 0) },
      $queryRawUnsafe: vi.fn(async () => []),
    };
    // 1) 非 pending 审批单与自批均拒绝
    await expect(assertClaimDecisionAuthority(
      tx,
      { id: 'ap-1', targetId: 'disp-1', status: 'approved', requesterId: 'u-other', payload: { snapshot: {} } },
      { userId: 'u-boss' },
      'normal',
    )).rejects.toThrow(/审批单已结束/);
    await expect(assertClaimDecisionAuthority(
      tx,
      { id: 'ap-2', targetId: 'disp-1', status: 'pending', requesterId: 'u-boss', payload: { snapshot: {} } },
      { userId: 'u-boss' },
      'normal',
    )).rejects.toMatchObject({ code: 'SELF_APPROVAL_FORBIDDEN', statusCode: 403 });

    // 2) 已结案案件禁止撤销
    const closedPrisma: any = {
      claimCase: { findUnique: vi.fn(async () => ({ id: 'case-closed', status: 'Closed', deletedAt: null })) },
      $queryRawUnsafe: vi.fn(async () => []),
      $transaction: async (fn: any) => fn(closedPrisma),
    };
    const cancelRes = await cancelClaimCase(closedPrisma, 'case-closed', '误点撤销', 'u-1');
    expect(cancelRes.ok).toBe(false);
    if (!cancelRes.ok) expect(cancelRes.error.code).toBe('INVALID_STATE');
  });

  it('Track C #9 & Track B P2-2: permissionGuard fail-closed 拦截 API Key 特权动词，toolAuthorization 封堵超管越过禁用/私有记忆与未映射实体', async () => {
    const app = express();
    app.use((req: any, _res, next) => {
      req.actor = { userId: 'u-api', roles: [], permissions: ['customs:clear', 'logistics:handle', 'qc:inspect', 'hr:salary:read', 'orders:read'], authorizationLoaded: true };
      req.authSource = 'api-key';
      next();
    });
    app.get('/ok-read', requirePermission('orders:read'), (_req, res) => res.json({ ok: true }));
    app.post('/clear', requirePermission('customs:clear'), (_req, res) => res.json({ ok: true }));
    app.post('/salary', requirePermission('hr:salary:read'), (_req, res) => res.json({ ok: true }));

    expect((await request(app).get('/ok-read')).status).toBe(200);
    expect([401, 403]).toContain((await request(app).post('/clear')).status);
    expect([401, 403]).toContain((await request(app).post('/salary')).status);

    const superAdminActor = {
      userId: 'u-boss',
      roles: ['owner'],
      departmentIds: [],
      permissionScopes: ['*'],
      memoryScopes: ['personal:u-boss'],
    } as any;
    // 超管不可读写他人 personal:<other> 记忆
    const crossMemWrite = authorizeToolAction(superAdminActor, {
      toolId: 'memory.write',
      input: { scope: 'personal:u-other', content: 'tamper' },
    });
    expect(crossMemWrite).toEqual({ allowed: false, reason: 'MEMORY_SCOPE_NOT_ALLOWED' });

    const crossMemRead = authorizeToolAction(superAdminActor, {
      toolId: 'memory.recall',
      input: { scope: 'personal:u-other', query: 'secret' },
    });
    expect(crossMemRead).toEqual({ allowed: false, reason: 'MEMORY_SCOPE_NOT_ALLOWED' });

    // 未映射实体类型 fail-closed
    const unmappedSearch = authorizeToolAction(superAdminActor, {
      toolId: 'entities.search',
      input: { entityTypes: ['secret.unknown_entity'] },
    });
    expect(unmappedSearch).toEqual({ allowed: false, reason: 'ENTITY_TYPE_NOT_AUTHORIZED' });
  });
});
