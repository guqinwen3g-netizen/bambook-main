import { describe, expect, it, vi } from 'vitest';
import { createApprovalCreateService, APPROVAL_CREATE_FAILED } from '../approvalCreateService';
import { NO_REVIEWER_RESOLVED } from '../approvalRoutingService';
import { currentCompanyId } from '../../auth/requestCompanyContext';

/**
 * approvalCreateService 契约测试（全 mock prisma + mock routingService）：
 *   - 三个 createOnce 字段（reviewerId / reviewerResolverRoute / departmentSnapshotId）来自路由解析
 *   - DR7-A2：clientSuppliedReviewerId 被忽略 + flag=true + 越权注入审计
 *   - NO_REVIEWER_RESOLVED 原样上抛（fail-closed）
 *   - 其他创建失败包装 APPROVAL_CREATE_FAILED
 *   - BASE-39-A2：departmentSnapshotId 快照值来源路由解析（=requester.primaryDeptId）
 */

function makeDeps(opts: {
  resolution?: { reviewerId: string; route: string; departmentSnapshotId: string };
  routingError?: any;
  createError?: any;
  /** DR-007 单人单次防重：已有 pending 单时 createBusinessApproval 幂等返回该单 */
  existingPending?: { id: string; status: string; payload?: Record<string, unknown> } | null;
} = {}) {
  const resolution = opts.resolution ?? {
    reviewerId: 'u_li',
    route: 'DEPT_HEAD',
    departmentSnapshotId: 'dept_garment',
  };
  const routingService = {
    resolveClaimLeader: opts.routingError ? vi.fn().mockRejectedValue(opts.routingError) : vi.fn().mockResolvedValue(resolution),
    resolveReviewerByDepartment: opts.routingError
      ? vi.fn().mockRejectedValue(opts.routingError)
      : vi.fn().mockResolvedValue(resolution),
  };
  const approvalCreate = opts.createError
    ? vi.fn().mockRejectedValue(opts.createError)
    : vi.fn().mockImplementation(async ({ data }: any) => ({ ...data }));
  // DR-007 单人单次防重：无 pending 单（默认 null → 走创建路径）
  const approvalFindFirst = vi.fn().mockResolvedValue(opts.existingPending ?? null);
  const auditCreate = vi.fn().mockResolvedValue({ id: 'AL-1' });
  const prisma: any = {
    approvalRequest: { create: approvalCreate, findFirst: approvalFindFirst },
    auditLog: { create: auditCreate },
  };
  return { prisma, routingService, approvalCreate, approvalFindFirst, auditCreate };
}

const baseInput = {
  requesterId: 'u_sun',
  actionType: 'order:moq-exemption',
  targetType: 'Order',
  targetId: 'SO_1',
  payload: { moqGap: '37.5%' },
};

describe('approvalCreateService: createOnce 字段写入', () => {
  it('reviewerId / reviewerResolverRoute / departmentSnapshotId 三字段来自路由解析结果', async () => {
    const { prisma, approvalCreate, routingService } = makeDeps();
    const svc = createApprovalCreateService({ prisma, routingService: routingService as any });
    const created = await svc.createBusinessApproval(baseInput);

    expect(routingService.resolveReviewerByDepartment).toHaveBeenCalledWith('u_sun');
    const data = approvalCreate.mock.calls[0][0].data;
    expect(data.reviewerId).toBe('u_li');
    expect(data.reviewerResolverRoute).toBe('DEPT_HEAD');
    expect(data.departmentSnapshotId).toBe('dept_garment');
    expect(data.status).toBe('pending');
    expect(data.requesterId).toBe('u_sun');
    expect(data.clientReviewerIdSupplied).toBe(false);
    expect(created.reviewerId).toBe('u_li');
  });

  it('未传 clientSuppliedReviewerId → 不写越权审计', async () => {
    const { prisma, auditCreate, routingService } = makeDeps();
    const svc = createApprovalCreateService({ prisma, routingService: routingService as any });
    await svc.createBusinessApproval(baseInput);
    expect(auditCreate).not.toHaveBeenCalled();
  });
});

describe('approvalCreateService: DR7-A2 前端越权传入守卫', () => {
  it('clientSuppliedReviewerId 被忽略：reviewerId 仍为解析值，flag=true，写审计', async () => {
    const { prisma, approvalCreate, auditCreate, routingService } = makeDeps();
    const svc = createApprovalCreateService({ prisma, routingService: routingService as any });
    await svc.createBusinessApproval({ ...baseInput, clientSuppliedReviewerId: 'u_sun' });

    const data = approvalCreate.mock.calls[0][0].data;
    // 绝不使用传入值（传入的是自己=想自批）
    expect(data.reviewerId).toBe('u_li');
    expect(data.clientReviewerIdSupplied).toBe(true);

    expect(auditCreate).toHaveBeenCalledTimes(1);
    const audit = auditCreate.mock.calls[0][0].data;
    expect(audit.action).toBe('APPROVAL_CLIENT_REVIEWERID_IGNORED_ATTEMPT');
    expect(audit.detail.suppliedReviewerId).toBe('u_sun');
    expect(audit.detail.resolvedReviewerId).toBe('u_li');
    expect(audit.fieldPath).toBe('reviewerId');
    expect(audit.afterValue).toBe('u_li');
  });
});

describe('approvalCreateService: fail-closed 错误语义', () => {
  it('routing 抛 NO_REVIEWER_RESOLVED → 原样上抛，绝不落库', async () => {
    const err = new Error('no reviewer') as any;
    err.code = NO_REVIEWER_RESOLVED;
    const { prisma, approvalCreate, routingService } = makeDeps({ routingError: err });
    const svc = createApprovalCreateService({ prisma, routingService: routingService as any });

    await expect(svc.createBusinessApproval(baseInput)).rejects.toMatchObject({
      code: NO_REVIEWER_RESOLVED,
    });
    expect(approvalCreate).not.toHaveBeenCalled();
  });

  it('DB 创建失败 → 包装 APPROVAL_CREATE_FAILED', async () => {
    const { prisma, routingService } = makeDeps({ createError: new Error('DB_BOOM') });
    const svc = createApprovalCreateService({ prisma, routingService: routingService as any });
    await expect(svc.createBusinessApproval(baseInput)).rejects.toMatchObject({
      code: APPROVAL_CREATE_FAILED,
    });
  });

  it('routing 抛非 NO_REVIEWER_RESOLVED 错误 → 包装 APPROVAL_CREATE_FAILED', async () => {
    const { prisma, routingService } = makeDeps({ routingError: new Error('CONN_LOST') });
    const svc = createApprovalCreateService({ prisma, routingService: routingService as any });
    await expect(svc.createBusinessApproval(baseInput)).rejects.toMatchObject({
      code: APPROVAL_CREATE_FAILED,
    });
  });
});

describe('approvalCreateService: BASE-39-A2 快照来源', () => {
  it('departmentSnapshotId 原样写入解析结果（快照创建时固化，后续部门调动不追溯）', async () => {
    const { prisma, approvalCreate, routingService } = makeDeps({
      resolution: { reviewerId: 'u_li', route: 'DEPT_HEAD', departmentSnapshotId: 'dept_garment' },
    });
    const svc = createApprovalCreateService({ prisma, routingService: routingService as any });
    await svc.createBusinessApproval(baseInput);
    expect(approvalCreate.mock.calls[0][0].data.departmentSnapshotId).toBe('dept_garment');
  });
});

describe('approvalCreateService: DR-007 单人单次防重', () => {
  it('未决目标相同但完整内容变化 → 显式冲突，不复用旧内容', async () => {
    const { prisma, routingService, approvalCreate } = makeDeps({ existingPending: { id: 'OLD', status: 'pending', payload: { moqGap: '10%' } } });
    await expect(createApprovalCreateService({ prisma, routingService: routingService as any }).createBusinessApproval(baseInput))
      .rejects.toMatchObject({ code: 'APPROVAL_PENDING_CONTENT_CHANGED', statusCode: 409 });
    expect(approvalCreate).not.toHaveBeenCalled();
  });

  it('事务客户端同时用于组织解析、审批创建和必需审计', async () => {
    const { prisma, routingService, approvalCreate, auditCreate } = makeDeps();
    const tx: any = { approvalRequest: { findFirst: vi.fn(async () => null), create: vi.fn(async ({ data }: any) => data) }, auditLog: { create: vi.fn(async () => ({})) } };
    await createApprovalCreateService({ prisma, routingService: routingService as any }).createBusinessApproval({ ...baseInput, client: tx, clientSuppliedReviewerId: 'intruder' });
    expect(routingService.resolveReviewerByDepartment).toHaveBeenCalledWith('u_sun', tx);
    expect(tx.approvalRequest.create).toHaveBeenCalledTimes(1);
    expect(tx.auditLog.create).toHaveBeenCalledTimes(1);
    expect(approvalCreate).not.toHaveBeenCalled();
    expect(auditCreate).not.toHaveBeenCalled();
  });

  it('索赔专用总领导路由不能落普通部门主管解析', async () => {
    const { prisma, routingService } = makeDeps();
    await createApprovalCreateService({ prisma, routingService: routingService as any }).createBusinessApproval({ ...baseInput,
      actionType: 'aftersales:claim-disposition', targetType: 'ClaimDisposition' });
    expect(routingService.resolveClaimLeader).toHaveBeenCalledWith('u_sun');
    expect(routingService.resolveReviewerByDepartment).not.toHaveBeenCalled();
  });

  it('索赔 action 与 target 单边错配不得创建', async () => {
    const { prisma, routingService, approvalCreate } = makeDeps();
    await expect(createApprovalCreateService({ prisma, routingService: routingService as any }).createBusinessApproval({ ...baseInput,
      targetType: 'ClaimDisposition' })).rejects.toMatchObject({ code: APPROVAL_CREATE_FAILED });
    expect(approvalCreate).not.toHaveBeenCalled();
  });
  it('同 requester+actionType+targetId 已有 pending 单 → 幂等返回既有单，不再 create', async () => {
    const existing = { id: 'ar_existing_1', status: 'pending', reviewerId: 'u_li', payload: baseInput.payload };
    const { prisma, approvalCreate, approvalFindFirst, routingService } = makeDeps({ existingPending: existing });
    const svc = createApprovalCreateService({ prisma, routingService: routingService as any });
    const result = await svc.createBusinessApproval(baseInput);
    expect(result).toMatchObject({ id: 'ar_existing_1', status: 'pending' });
    expect(approvalFindFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          requesterId: 'u_sun', actionType: 'order:moq-exemption', targetType: 'Order', targetId: 'SO_1', status: 'pending',
        }),
      }),
    );
    expect(approvalCreate).not.toHaveBeenCalled();
  });

  it('无 pending 单 → 正常走创建路径', async () => {
    const { approvalCreate, approvalFindFirst, routingService, prisma } = makeDeps();
    const svc = createApprovalCreateService({ prisma, routingService: routingService as any });
    await svc.createBusinessApproval(baseInput);
    expect(approvalFindFirst).toHaveBeenCalled();
    expect(approvalCreate).toHaveBeenCalledTimes(1);
  });

  it('审批单与越权审计 ID 均使用 crypto.randomUUID()', async () => {
    const { prisma, approvalCreate, auditCreate, routingService } = makeDeps();
    const svc = createApprovalCreateService({ prisma, routingService: routingService as any });
    await svc.createBusinessApproval({ ...baseInput, clientSuppliedReviewerId: 'u_spoof' });
    expect(approvalCreate.mock.calls[0][0].data.id).toMatch(/^ar_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
    expect(auditCreate.mock.calls[0][0].data.id).toMatch(/^alog_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
  });

  it('命中既有 pending 单且 clientSuppliedReviewerId 非空 → 返回既有单并补写越权审计', async () => {
    const existing = {
      id: 'ar_existing_2',
      status: 'pending',
      reviewerId: 'u_existing_reviewer',
      reviewerResolverRoute: 'DEPT_HEAD',
      payload: baseInput.payload,
    };
    const { prisma, approvalCreate, auditCreate, routingService } = makeDeps({ existingPending: existing });
    const svc = createApprovalCreateService({ prisma, routingService: routingService as any });
    const result = await svc.createBusinessApproval({ ...baseInput, clientSuppliedReviewerId: 'u_hacker' });
    expect(result).toBe(existing);
    expect(approvalCreate).not.toHaveBeenCalled();
    expect(auditCreate).toHaveBeenCalledTimes(1);
    const audit = auditCreate.mock.calls[0][0].data;
    expect(audit.id).toMatch(/^alog_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
    expect(audit.action).toBe('APPROVAL_CLIENT_REVIEWERID_IGNORED_ATTEMPT');
    expect(audit.targetId).toBe('ar_existing_2');
    expect(audit.detail).toMatchObject({
      source: 'approvalCreateService',
      suppliedReviewerId: 'u_hacker',
      resolvedReviewerId: 'u_existing_reviewer',
      route: 'DEPT_HEAD',
      existingPendingHit: true,
    });
  });

  it('未传 client 但 prisma 支持 $transaction/$executeRaw 时加事务级咨询锁；内容冲突原样上抛', async () => {
    const order: string[] = [];
    const executeRaw = vi.fn(async () => { order.push('lock'); return 1; });
    const findFirst = vi.fn(async () => { order.push('find'); return null; });
    const create = vi.fn(async ({ data }: any) => { order.push('create'); return data; });
    const auditCreate = vi.fn(async () => ({}));
    const tx: any = { approvalRequest: { findFirst, create }, auditLog: { create: auditCreate }, $executeRaw: executeRaw };
    const transaction = vi.fn(async (fn: any) => fn(tx));
    const routingService = {
      resolveClaimLeader: vi.fn(),
      resolveReviewerByDepartment: vi.fn(async () => ({ reviewerId: 'u_li', route: 'DEPT_HEAD', departmentSnapshotId: 'dept_g' })),
    };
    const svc = createApprovalCreateService({ prisma: { $transaction: transaction } as any, routingService: routingService as any });
    await svc.createBusinessApproval(baseInput);
    expect(transaction).toHaveBeenCalledTimes(1);
    expect(routingService.resolveReviewerByDepartment).toHaveBeenCalledWith('u_sun', tx);
    expect(executeRaw).toHaveBeenCalledTimes(1);
    expect(order).toEqual(['lock', 'find', 'create']);

    findFirst.mockResolvedValueOnce({ id: 'OLD', status: 'pending', payload: { moqGap: 'changed' } } as any);
    await expect(svc.createBusinessApproval(baseInput)).rejects.toMatchObject({ code: 'APPROVAL_PENDING_CONTENT_CHANGED', statusCode: 409 });
  });

  it('传入 client 含 $executeRaw 时直接在事务内加锁，不再嵌套 $transaction', async () => {
    const { routingService } = makeDeps();
    const transaction = vi.fn();
    const tx: any = {
      $executeRaw: vi.fn(async () => 1),
      approvalRequest: { findFirst: vi.fn(async () => null), create: vi.fn(async ({ data }: any) => data) },
      auditLog: { create: vi.fn(async () => ({})) },
    };
    const svc = createApprovalCreateService({ prisma: { $transaction: transaction } as any, routingService: routingService as any });
    await svc.createBusinessApproval({ ...baseInput, client: tx });
    expect(transaction).not.toHaveBeenCalled();
    expect(tx.$executeRaw).toHaveBeenCalledTimes(1);
  });

  it('显式 companyId 透传至非报价路由解析、咨询锁键与防重查询条件', async () => {
    const COMPANY_A = '00000000-0000-4000-8000-00000000000a';
    const COMPANY_B = '00000000-0000-4000-8000-00000000000b';
    const seenCompanies: Array<string | null | undefined> = [];
    const seenLocks: string[] = [];
    const findFirst = vi.fn(async () => null);
    const tx: any = {
      $executeRaw: vi.fn(async (_strings: TemplateStringsArray, ...values: unknown[]) => { seenLocks.push(String(values[0])); return 1; }),
      approvalRequest: { findFirst, create: vi.fn(async ({ data }: any) => data) },
      auditLog: { create: vi.fn(async () => ({})) },
    };
    const routingService = {
      resolveReviewerByDepartment: vi.fn(async () => {
        seenCompanies.push(currentCompanyId());
        return { reviewerId: 'u_li', route: 'DEPT_HEAD', departmentSnapshotId: `dept_${currentCompanyId()}` };
      }),
      resolveClaimLeader: vi.fn(async () => {
        seenCompanies.push(currentCompanyId());
        return { reviewerId: 'u_boss', route: 'CLAIM_GENERAL_LEADER', departmentSnapshotId: `dept_${currentCompanyId()}` };
      }),
    };
    const svc = createApprovalCreateService({ prisma: { $transaction: vi.fn(async (fn: any) => fn(tx)) } as any, routingService: routingService as any });

    await svc.createBusinessApproval({ ...baseInput, companyId: COMPANY_A });
    await svc.createBusinessApproval({ ...baseInput, companyId: COMPANY_B, actionType: 'aftersales:claim-disposition', targetType: 'ClaimDisposition' });

    expect(seenCompanies).toEqual([COMPANY_A, COMPANY_B]);
    expect(seenLocks[0]).toContain(COMPANY_A);
    expect(seenLocks[1]).toContain(COMPANY_B);
    expect(seenLocks[0]).not.toBe(seenLocks[1]);
    expect(findFirst.mock.calls[0][0].where).toMatchObject({
      departmentSnapshotId: `dept_${COMPANY_A}`,
      reviewer: { status: 'active', deletedAt: null, companyMembers: { some: { companyId: COMPANY_A, status: 'active' } } },
    });
    expect(findFirst.mock.calls[1][0].where).toMatchObject({
      departmentSnapshotId: `dept_${COMPANY_B}`,
      reviewer: { status: 'active', deletedAt: null, companyMembers: { some: { companyId: COMPANY_B, status: 'active' } } },
    });
  });

  it('P2-1 quotation:total_approve 错配 targetType 或缺少 targetId 时 fail-closed', async () => {
    const { prisma, routingService, approvalCreate } = makeDeps();
    const svc = createApprovalCreateService({ prisma, routingService: routingService as any });
    await expect(svc.createBusinessApproval({
      ...baseInput,
      actionType: 'quotation:total_approve',
      targetType: 'Order',
      targetId: 'QT-1',
    })).rejects.toMatchObject({ code: APPROVAL_CREATE_FAILED });
    await expect(svc.createBusinessApproval({
      ...baseInput,
      actionType: 'quotation:total_approve',
      targetType: 'Quotation',
      targetId: null,
    })).rejects.toMatchObject({ code: APPROVAL_CREATE_FAILED });
    expect(approvalCreate).not.toHaveBeenCalled();
  });

  it('P2-2 忽略前端传入 reviewerId 的审计记录写入 effectiveCompanyId', async () => {
    const COMPANY_A = '00000000-0000-4000-8000-00000000000a';
    const { prisma, auditCreate, routingService } = makeDeps();
    const svc = createApprovalCreateService({ prisma, routingService: routingService as any });
    await svc.createBusinessApproval({
      ...baseInput,
      companyId: COMPANY_A,
      clientSuppliedReviewerId: 'u_spoof',
    });
    expect(auditCreate.mock.calls[0][0].data.companyId).toBe(COMPANY_A);

    const existing = {
      id: 'ar_existing_co',
      status: 'pending',
      reviewerId: 'u_li',
      reviewerResolverRoute: 'DEPT_HEAD',
      payload: baseInput.payload,
    };
    const deps2 = makeDeps({ existingPending: existing });
    const svc2 = createApprovalCreateService({ prisma: deps2.prisma, routingService: deps2.routingService as any });
    await svc2.createBusinessApproval({
      ...baseInput,
      companyId: COMPANY_A,
      clientSuppliedReviewerId: 'u_spoof',
    });
    expect(deps2.auditCreate.mock.calls[0][0].data.companyId).toBe(COMPANY_A);
  });

  it('空白 companyId 归一化为 null，避免空串写入 @db.Uuid 字段', async () => {
    const { prisma, approvalFindFirst, auditCreate, routingService } = makeDeps();
    const svc = createApprovalCreateService({ prisma, routingService: routingService as any });
    await svc.createBusinessApproval({
      ...baseInput,
      companyId: '   ',
      clientSuppliedReviewerId: 'u_spoof',
    });
    expect(approvalFindFirst.mock.calls[0][0].where.reviewer).toEqual({
      status: 'active',
      deletedAt: null,
    });
    expect(auditCreate.mock.calls[0][0].data.companyId).toBeNull();
  });

  it('quotation:total_approve 仅含空白字符的 targetId 也 fail-closed', async () => {
    const { prisma, routingService, approvalCreate } = makeDeps();
    const svc = createApprovalCreateService({ prisma, routingService: routingService as any });
    await expect(svc.createBusinessApproval({
      ...baseInput,
      actionType: 'quotation:total_approve',
      targetType: 'Quotation',
      targetId: '   ',
    })).rejects.toMatchObject({ code: APPROVAL_CREATE_FAILED });
    expect(approvalCreate).not.toHaveBeenCalled();
  });

  it('无 companyId 的防重查询同样排除停用或已删除的审批人', async () => {
    const { prisma, approvalFindFirst, routingService } = makeDeps();
    const svc = createApprovalCreateService({ prisma, routingService: routingService as any });
    await svc.createBusinessApproval({ ...baseInput, companyId: null });
    expect(approvalFindFirst).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({
        reviewer: { status: 'active', deletedAt: null },
      }),
    }));
  });
});
