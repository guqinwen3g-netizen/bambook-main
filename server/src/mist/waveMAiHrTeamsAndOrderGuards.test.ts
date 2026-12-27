import { describe, expect, it, vi } from 'vitest';
import express from 'express';
import request from 'supertest';
import { createMistState, type MistContext } from '../shared/mistWorkspace';
import { projectState } from './access';
import { agentQuery } from './agentRead';
import { createHRRouter } from '../hr/route';
import { createHrService } from '../hr/hrService';
import { createCompanyEmploymentService } from '../hr/companyEmploymentService';
import { createTeamShareService } from '../teams/teamShareService';
import { createOrderMainApprovalService } from '../orders/orderMainApprovalService';
import { saveStoredDailyBrief } from './dailyBrief';
import { handleMcpMessage, type McpRepository } from './agentMcp';

describe('Wave M2 backend security, privacy, concurrency & ERP regression guards', () => {
  it('[M2 P1-1] blocks non-admin HR from transferring a company admin even with unchanged role', async () => {
    const company = {
      id: 'co-1',
      status: 'active',
      settings: { administratorIds: ['u-admin'] },
    };
    const prisma: any = {
      $transaction: async (fn: any) => fn(prisma),
      $queryRaw: vi.fn(async () => [{ id: 'co-1' }]),
      company: { findUnique: vi.fn(async () => company) },
      companyMember: {
        findUnique: vi.fn(async ({ where }: any) => {
          const uid = where?.companyId_userId?.userId;
          if (uid === 'u-hr') {
            return {
              userId: 'u-hr',
              status: 'active',
              user: { id: 'u-hr', status: 'active', deletedAt: null, roles: [{ roleId: 'role-hr', departmentId: 'dept-hr', role: { id: 'role-hr', code: 'HR' } }] },
            };
          }
          if (uid === 'u-admin') {
            return {
              userId: 'u-admin',
              status: 'active',
              user: { id: 'u-admin', status: 'active', deletedAt: null, roles: [{ roleId: 'role-sales-mgr', departmentId: 'dept-a', role: { id: 'role-sales-mgr', code: 'SALES_MANAGER' } }] },
            };
          }
          return null;
        }),
      },
      employeeProfile: {
        findUnique: vi.fn(async () => ({ id: 'ep-1', userId: 'u-admin', employmentStatus: 'Regular', hireDate: '2025-01-01', deletedAt: null })),
      },
      employmentEvent: { findFirst: vi.fn(async () => null) },
    };
    const svc = createCompanyEmploymentService(prisma, 'co-1', 'u-hr', { canAssignJobs: false });
    await expect(svc.recordEmploymentEvent('u-hr', {
      userId: 'u-admin',
      type: 'Transfer',
      effectiveDate: '2026-10-20',
      toDeptId: 'dept-b',
      toRoleId: 'role-sales-mgr',
    } as any)).rejects.toMatchObject({ statusCode: 403, code: 'FORBIDDEN' });
  });

  it('[M2 P1-2] isolates colleague supervision tasks and nudge notes in projectState and agentQuery', () => {
    const ctx: MistContext = { id: () => 'm2-1', now: '2026-10-20T04:00:00Z', actorId: 'boss', actorName: '王总' };
    const state = createMistState(ctx, 'empty');
    state.tasks.push(
      {
        id: 't-sup-other',
        title: '督办同事私密提醒',
        kind: 'supervision',
        due: '2026-10-25',
        done: false,
        assigneeIds: ['u-colleague'],
        nudge: { byId: 'u-boss', byName: '王总', at: ctx.now, note: '私密绩效督办评语' },
      } as any,
      {
        id: 't-sup-mine',
        title: '给我的督办',
        kind: 'supervision',
        due: '2026-10-25',
        done: false,
        assigneeIds: ['u-me'],
        nudge: { byId: 'u-boss', byName: '王总', at: ctx.now, note: '我的督办评语' },
      } as any,
      {
        id: 't-direct-read',
        title: '同事专属跟进',
        kind: 'order',
        due: '2026-10-25',
        done: false,
        assigneeIds: ['u-colleague'],
        permission: 'orders:read',
      } as any,
    );
    state.events.push({ id: 'ev-sup', at: ctx.now, actor: '王总', entityType: 'task', entityId: 't-sup-other', text: '私密绩效督办评语' } as any);

    const financeActor = { userId: 'u-me', companyId: 'co-1', permissions: ['orders:read', 'finance:read'] } as any;
    const projected = projectState(state, financeActor, () => createMistState(ctx, 'empty'));
    expect(projected.state.tasks.map(t => t.id)).not.toContain('t-sup-other');
    expect(projected.state.tasks.map(t => t.id)).toContain('t-sup-mine');
    expect(projected.state.events.map(e => e.id)).not.toContain('ev-sup');

    const queried = agentQuery(state, financeActor, { type: 'todo_task', limit: 20 });
    expect(queried.results.map((item: any) => item.id)).toEqual(['t-sup-mine']);

    const supervisorActor = { userId: 'u-boss', companyId: 'co-1', permissions: ['orders:read', 'relations:admin'] } as any;
    const supProjected = projectState(state, supervisorActor, () => createMistState(ctx, 'empty'));
    expect(supProjected.state.tasks.map(t => t.id)).toContain('t-sup-other');
  });

  it('[M2 P1-3] routes bambook_fabric_cost_calc through repository.fabricCostCalc on unprojected state', async () => {
    const fabricCostCalc = vi.fn(async () => ({
      revision: 12,
      standard: { id: 'std-1', version: 1, effectiveFrom: '2026-10-01' },
      result: { finalExFactoryPriceCny: 96.5, costBreakdownMasked: true, quoteComparison: { deviationAmount: 10 } },
    }));
    const repo = {
      getForAgent: vi.fn(async () => { throw new Error('should not compute from projected state'); }),
      fabricCostCalc,
    } as unknown as McpRepository;
    const salesCaller = {
      userId: 'u-sales',
      permissions: ['pricing:read'],
      actorKind: 'agent',
      agentMode: 'read',
      agentTaskLease: { workspaceId: 'ws-1', taskId: 't1', runId: 'r1' },
    } as any;
    const res = await handleMcpMessage(repo, salesCaller, {
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: {
        name: 'bambook_fabric_cost_calc',
        arguments: {
          workspaceId: 'ws-1',
          meterWeightGsm: 500,
          yarnCount: 20,
          colorCount: 1,
          orderMeters: 1000,
          compositions: [{ fiberKey: 'fiber_a', ratioPercent: 100 }],
          supplierQuoteCny: 106.5,
        },
      },
    }, e => String(e)) as any;
    expect(res.result.isError).toBeUndefined();
    expect(fabricCostCalc).toHaveBeenCalledWith(
      salesCaller,
      'ws-1',
      expect.objectContaining({ preserveCallerQuoteComparison: true }),
    );
  });

  it('[M2 P1-4] PATCH /hr/teams/:id validates existing leaderId belongs to new departmentId when leaderId is omitted', async () => {
    const prisma: any = {
      department: {
        findUnique: vi.fn(async ({ where }: any) => (where?.id === 'dept-b' ? { id: 'dept-b', parentId: 'dept-root', status: 'active', deletedAt: null } : null)),
        findFirst: vi.fn(async ({ where }: any) => (where?.id === 'dept-b' ? { id: 'dept-b', parentId: 'dept-root', status: 'active', deletedAt: null } : null)),
      },
      team: {
        findFirst: vi.fn(async () => ({ id: 't-1', status: 'active', deletedAt: null, updatedAt: new Date('2026-10-01T00:00:00Z'), departmentId: 'dept-a', leaderId: 'u-leader-a' })),
        updateMany: vi.fn(async () => ({ count: 1 })),
      },
      userRole: { findFirst: vi.fn(async () => null) },
    };
    const app = express();
    app.use(express.json());
    app.use('/hr', createHRRouter({ prisma, requireAuth: false }));

    const res = await request(app)
      .patch('/hr/teams/t-1')
      .send({ departmentId: 'dept-b' });
    expect(res.status).toBe(400);
    expect(res.body.error).toBe('VALIDATION_FAILED');
    expect(prisma.team.updateMany).not.toHaveBeenCalled();
  });

  it('[M2 P1-5] teamShareService enforces companyId tenant isolation and 200-item batch cap', async () => {
    const prisma: any = {
      team: {
        findFirst: vi.fn(async () => null),
        findUnique: vi.fn(async () => ({ id: 'team-other-co', deletedAt: null, status: 'active' })),
      },
      teamMember: { findFirst: vi.fn(async () => null) },
      teamDataGrant: { findUnique: vi.fn(async () => ({ id: 'g-1', revokedAt: null })) },
    };
    const svc = createTeamShareService(prisma);
    const manager = { userId: 'u-mgr', companyId: 'co-a', roles: ['admin'], permissions: ['relations:admin'] } as any;

    const tooMany = await svc.grantEntitiesToTeam(
      manager,
      'team-1',
      Array.from({ length: 201 }, (_, i) => ({ entityType: 'relation' as const, entityId: `c-${i}`, permission: 'read' as const })),
    );
    expect(tooMany.ok).toBe(false);
    expect((tooMany as any).error.code).toBe('INVALID_GRANT');

    const crossGrant = await svc.grantEntitiesToTeam(manager, 'team-other-co', [{ entityType: 'relation', entityId: 'c-1', permission: 'read' }]);
    expect(crossGrant.ok).toBe(false);
    expect((crossGrant as any).error.code).toBe('TEAM_NOT_FOUND');

    const crossRevoke = await svc.revokeGrant(manager, 'team-other-co', 'relation', 'c-1', '测试');
    expect(crossRevoke.ok).toBe(false);
    expect((crossRevoke as any).error.code).toBe('TEAM_NOT_FOUND');
  });

  it('[M2 P1-6] orderMainApprovalService.withdraw rejects missing write permission before FOR UPDATE lock', async () => {
    const queryRaw = vi.fn();
    const prisma: any = {
      $transaction: async (fn: any) => fn(prisma),
      $queryRaw: queryRaw,
      userAccount: {
        findFirst: vi.fn(async () => ({
          id: 'u-readonly',
          email: 'viewer@test.local',
          displayName: '只读',
          status: 'active',
          deletedAt: null,
          primaryDepartment: null,
          roles: [{ role: { id: 'r-v', companyId: 'co-1', code: 'VIEWER', permissions: [{ permission: { scope: 'orders:read' } }] }, department: null, departmentId: null }],
        })),
      },
      userPermissionOverrides: { findMany: vi.fn(async () => []) },
      department: { findMany: vi.fn(async () => []) },
      company: { findUnique: vi.fn(async () => ({ id: 'co-1', status: 'active', settings: {} })) },
      companyMember: { findFirst: vi.fn(async () => ({ companyId: 'co-1', status: 'active', company: { id: 'co-1', status: 'active', settings: {} } })) },
      approvalRequest: { findUnique: vi.fn(async () => ({ id: 'app-other', targetId: 'ord-other', targetType: 'Order', actionType: 'order:main_approval' })) },
    };
    const svc = createOrderMainApprovalService(prisma);
    await expect(svc.withdraw({
      approvalId: 'app-other',
      actor: { userId: 'u-readonly', companyId: 'co-1', permissions: ['orders:read'], authorizationLoaded: true } as any,
      requestKey: 'rk-1',
      reviewContentVersion: 'a'.repeat(64),
      reason: '探测',
    })).rejects.toMatchObject({ statusCode: 403, code: 'FORBIDDEN' });
    expect(queryRaw).not.toHaveBeenCalled();
  });

  it('[M2 P2-2 & P2-5] saveStoredDailyBrief propagates P2002 for clean tx retry, and hrService blocks closed-cycle review transitions & invalid course patches', async () => {
    const p2002 = Object.assign(new Error('unique'), { code: 'P2002' });
    const updateMany = vi.fn();
    const dbBrief: any = {
      mistCommandReceipt: {
        findUnique: vi.fn(async () => null),
        findFirst: vi.fn(async () => null),
        create: vi.fn(async () => { throw p2002; }),
        updateMany,
      },
    };
    await expect(saveStoredDailyBrief(dbBrief, 'ws-1', 'u-1', '2026-10-20', 'zh-CN', 'hash-1', { headline: 'h', items: [] } as any))
      .rejects.toMatchObject({ code: 'P2002' });
    expect(updateMany).not.toHaveBeenCalled();

    const hrDb: any = {
      performanceReview: {
        findUnique: vi.fn(async () => ({ id: 'rev-1', cycleId: 'cyc-1', status: 'Draft' })),
        updateMany: vi.fn(async () => ({ count: 1 })),
      },
      performanceCycle: {
        findUnique: vi.fn(async () => ({ id: 'cyc-1', status: 'Closed' })),
      },
      trainingCourse: {
        findUnique: vi.fn(async () => ({ id: 'c-1', startDate: '2026-10-10', endDate: '2026-10-12', deletedAt: null })),
        update: vi.fn(),
      },
    };
    const hr = createHrService(hrDb);
    await expect(hr.submitPerformanceReview('rev-1')).rejects.toMatchObject({ code: 'INVALID_TRANSITION' });
    await expect(hr.updateTrainingCourse('c-1', { capacity: -5 })).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
    await expect(hr.updateTrainingCourse('c-1', { startDate: '2026-10-20', endDate: '2026-10-10' })).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
  });
});
