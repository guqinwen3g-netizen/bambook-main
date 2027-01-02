import express from 'express';
import request from 'supertest';
import { describe, expect, it, vi } from 'vitest';
import { createAuthService } from '../auth/service';
import { lookupErrorCode } from '../shared/errorCodes';
import { createHRRouter } from './route';
import * as organizationService from './organizationService';

vi.mock('./organizationService', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./organizationService')>();
  return {
    ...actual,
    createOrganizationDepartment: vi.fn(actual.createOrganizationDepartment),
  };
});

const TEST_COMPANY_ID = '00000000-0000-4000-8000-0000000000c1';

// HR 路由要求 owner/admin 角色（与 admin 路由同模式），用 owner token 通过守卫
function ownerToken(companyId?: string | null) {
  return createAuthService().signToken({
    userId: 'owner-1',
    displayName: 'Owner',
    roles: ['owner'],
    permissions: [],
    departmentIds: [],
    ...(companyId !== undefined ? { companyId } : {}),
  });
}

// K1 测试身份：财务（legacy finance → FINANCE，持 hr:read 但无 sensitive:salary）
function financeToken(companyId?: string | null) {
  return createAuthService().signToken({
    userId: 'fin-1',
    displayName: 'Finance',
    roles: ['finance'],
    permissions: [],
    departmentIds: [],
    ...(companyId !== undefined ? { companyId } : {}),
  });
}

// K1 测试身份：系统管理员（legacy admin → ADMIN，持 hr:read|hr:write 但无 sensitive:salary）
function adminToken(companyId?: string | null) {
  return createAuthService().signToken({
    userId: 'admin-1',
    displayName: 'Admin',
    roles: ['admin'],
    permissions: [],
    departmentIds: [],
    ...(companyId !== undefined ? { companyId } : {}),
  });
}

// K1 测试身份：被显式授权薪酬明细的指定 HR（JWT permissions 携带 sensitive:salary）
function hrSalaryToken(companyId?: string | null) {
  return createAuthService().signToken({
    userId: 'hr-1',
    displayName: 'HR Salary',
    roles: [],
    permissions: ['hr:read', 'hr:write', 'sensitive:salary'],
    departmentIds: [],
    ...(companyId !== undefined ? { companyId } : {}),
  });
}

function makeApp(prisma: any, opts: { requireAuth?: boolean } = {}) {
  const app = express();
  app.use(express.json());
  app.use('/hr', createHRRouter({ prisma, requireAuth: opts.requireAuth ?? true }));
  return app;
}

describe('HR personnel route filters erased users', () => {
  it('keeps disabled users visible but filters erased users from personnel list', async () => {
    // 三类用户：
    //  - activeUser：正常在职员工
    //  - disabledUser：停用账号（status='disabled'），按设计应保留在列表，标记停用
    //  - erasedUser：抹除个人数据（metadata.erased + deletionMode='erase-personal-data'），
    //    admin 路由会把它 status 改成 'disabled'，HR personnel 必须再过滤 metadata 才不会泄漏
    const activeUser = {
      id: 'user-active',
      displayName: 'Active User',
      email: 'active@example.com',
      status: 'active',
      roles: [],
      primaryDeptId: null,
      primaryDepartment: null,
      metadata: null,
      // Personnel list only shows sign-in accounts (passwordHash present).
      passwordHash: 'synthetic-hash',
      companyMembers: [{ status: 'active' }],
      lastLoginAt: null,
      lastLoginIp: null,
      createdAt: new Date('2026-01-01T00:00:00Z'),
      updatedAt: new Date('2026-01-02T00:00:00Z'),
      deletedAt: null,
    };
    const disabledUser = {
      ...activeUser,
      id: 'user-disabled',
      displayName: 'Disabled User',
      email: 'disabled@example.com',
      status: 'disabled',
      companyMembers: [{ status: 'suspended' }],
      metadata: { disabledBy: 'owner-1', disabledAt: '2026-02-01T00:00:00Z' },
      deletedAt: BigInt(123),
    };
    const erasedUser = {
      ...disabledUser,
      id: 'user-erased',
      displayName: '已抹除用户 erased',
      email: null,
      metadata: {
        erased: true,
        erasedAt: '2026-03-01T00:00:00Z',
        erasedBy: 'owner-1',
        deletionMode: 'erase-personal-data',
      },
    };
    const prisma = {
      userAccount: {
        findMany: vi.fn().mockResolvedValue([activeUser, disabledUser, erasedUser]),
      },
      department: {
        findMany: vi.fn().mockResolvedValue([
          { id: 'dept-sales', name: '业务部', parentId: null, status: 'active', companyId: TEST_COMPANY_ID },
        ]),
      },
      role: {
        findMany: vi.fn().mockResolvedValue([]),
      },
      jobPosition: {
        findMany: vi.fn().mockResolvedValue([]),
      },
    };

    const res = await request(makeApp(prisma))
      .get('/hr/personnel')
      .set('Authorization', `Bearer ${ownerToken(TEST_COMPANY_ID)}`);

    expect(res.status).toBe(200);
    expect(prisma.userAccount.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { companyMembers: { some: { companyId: TEST_COMPANY_ID, status: { in: ['active', 'suspended'] } } } },
    }));
    // 关键断言：erased 用户被过滤，active + disabled 用户保留
    expect(res.body.personnel).toHaveLength(2);
    expect(JSON.stringify(res.body)).not.toContain('synthetic-hash');
    const ids = res.body.personnel.map((u: any) => u.id);
    expect(ids).toContain('user-active');
    expect(ids).toContain('user-disabled');
    expect(ids).not.toContain('user-erased');
  });

  it('also filters users with deletionMode=erase-personal-data but no erased flag', async () => {
    // 防御性 case：仅 deletionMode=erase-personal-data 但 metadata.erased 未设置
    // 设计真源要求两个条件任一命中即过滤
    const normalUser = {
      id: 'user-normal',
      displayName: 'Normal',
      email: 'normal@example.com',
      status: 'active',
      roles: [],
      primaryDeptId: null,
      primaryDepartment: null,
      metadata: null,
      // Personnel list only shows sign-in accounts (passwordHash present).
      passwordHash: 'synthetic-hash',
      companyMembers: [{ status: 'active' }],
      lastLoginAt: null,
      lastLoginIp: null,
      createdAt: new Date('2026-01-01T00:00:00Z'),
      updatedAt: new Date('2026-01-02T00:00:00Z'),
      deletedAt: null,
    };
    const erasedByModeOnly = {
      ...normalUser,
      id: 'user-mode-only',
      displayName: '已抹除用户 modeonly',
      email: null,
      status: 'disabled',
      companyMembers: [{ status: 'suspended' }],
      metadata: { deletionMode: 'erase-personal-data' },
      deletedAt: BigInt(456),
    };
    const prisma = {
      userAccount: {
        findMany: vi.fn().mockResolvedValue([normalUser, erasedByModeOnly]),
      },
      department: { findMany: vi.fn().mockResolvedValue([]) },
      role: { findMany: vi.fn().mockResolvedValue([]) },
      jobPosition: { findMany: vi.fn().mockResolvedValue([]) },
    };

    const res = await request(makeApp(prisma))
      .get('/hr/personnel')
      .set('Authorization', `Bearer ${ownerToken(TEST_COMPANY_ID)}`);

    expect(res.status).toBe(200);
    expect(res.body.personnel).toHaveLength(1);
    expect(res.body.personnel[0].id).toBe('user-normal');
  });
});

/**
 * K1 工资保密门禁（批次二）：薪酬明细接口（/salary-structures、/payroll-runs、/payroll-items）
 * 在 hr:read|write 全局门之上叠加 sensitive:salary 敏感 scope。
 * 矩阵真源：仅 SuperAdmin + 被显式授权的指定 HR 持有；FINANCE（hr:read）与
 * ADMIN（hr:read|hr:write）均未授予 → 越权访问必须 403。
 */
describe('K1 · 工资保密门禁（sensitive:salary）', () => {
  function makeSalaryPrisma() {
    return {
      salaryStructure: { findMany: vi.fn().mockResolvedValue([]) },
      payrollRun: { findMany: vi.fn().mockResolvedValue([]) },
    };
  }

  it('财务（hr:read 但无 sensitive:salary）读薪资结构 → 403', async () => {
    const prisma = makeSalaryPrisma();
    const res = await request(makeApp(prisma))
      .get('/hr/salary-structures/user-1')
      .set('Authorization', `Bearer ${financeToken()}`);
    expect(res.status).toBe(403);
    expect(res.body.code).toBe('INSUFFICIENT_SCOPE');
    expect(res.body.message).toContain('没有执行该操作的权限');
    expect(res.body.message).not.toContain('sensitive:salary');
    expect(prisma.salaryStructure.findMany).not.toHaveBeenCalled();
  });

  it('财务（hr:read 但无 sensitive:salary）读工资单列表 → 403', async () => {
    const prisma = makeSalaryPrisma();
    const res = await request(makeApp(prisma))
      .get('/hr/payroll-runs')
      .set('Authorization', `Bearer ${financeToken()}`);
    expect(res.status).toBe(403);
    expect(prisma.payrollRun.findMany).not.toHaveBeenCalled();
  });

  it('总领导（hr:read|hr:write 但无 sensitive:salary）读工资单 → 403', async () => {
    const prisma = makeSalaryPrisma();
    const res = await request(makeApp(prisma))
      .get('/hr/payroll-runs')
      .set('Authorization', `Bearer ${adminToken()}`);
    expect(res.status).toBe(403);
    expect(prisma.payrollRun.findMany).not.toHaveBeenCalled();
  });

  it('总领导（hr:write 但无 sensitive:salary）写薪资结构 → 403', async () => {
    const prisma = makeSalaryPrisma();
    const res = await request(makeApp(prisma))
      .post('/hr/salary-structures')
      .set('Authorization', `Bearer ${adminToken()}`)
      .send({ userId: 'user-1', baseSalary: 10000, effectiveFrom: '2026-09-01' });
    expect(res.status).toBe(403);
  });

  it('指定 HR（sensitive:salary 已授权）读薪资结构通过敏感门，并被纵深隔离门拦为 403 TENANT_ROUTE_UNAVAILABLE', async () => {
    const prisma = makeSalaryPrisma();
    for (const token of [hrSalaryToken(TEST_COMPANY_ID), hrSalaryToken()]) {
      const res = await request(makeApp(prisma))
        .get('/hr/salary-structures/user-1')
        .set('Authorization', `Bearer ${token}`);
      expect(res.status).toBe(403);
      expect(res.body.error).toBe('TENANT_ROUTE_UNAVAILABLE');
      expect(res.body.code).not.toBe('INSUFFICIENT_SCOPE');
    }
    expect(prisma.salaryStructure.findMany).not.toHaveBeenCalled();
  });

  it('指定 HR（sensitive:salary 已授权）读工资单列表通过敏感门，并被纵深隔离门拦为 403 TENANT_ROUTE_UNAVAILABLE', async () => {
    const prisma = makeSalaryPrisma();
    for (const token of [hrSalaryToken(TEST_COMPANY_ID), hrSalaryToken()]) {
      const res = await request(makeApp(prisma))
        .get('/hr/payroll-runs')
        .set('Authorization', `Bearer ${token}`);
      expect(res.status).toBe(403);
      expect(res.body.error).toBe('TENANT_ROUTE_UNAVAILABLE');
      expect(res.body.code).not.toBe('INSUFFICIENT_SCOPE');
    }
    expect(prisma.payrollRun.findMany).not.toHaveBeenCalled();
  });

  it('SuperAdmin（owner 特判全通）读工资单列表通过敏感门，并被纵深隔离门拦为 403 TENANT_ROUTE_UNAVAILABLE', async () => {
    const prisma = makeSalaryPrisma();
    for (const token of [ownerToken(TEST_COMPANY_ID), ownerToken()]) {
      const res = await request(makeApp(prisma))
        .get('/hr/payroll-runs')
        .set('Authorization', `Bearer ${token}`);
      expect(res.status).toBe(403);
      expect(res.body.error).toBe('TENANT_ROUTE_UNAVAILABLE');
      expect(res.body.code).not.toBe('INSUFFICIENT_SCOPE');
    }
    expect(prisma.payrollRun.findMany).not.toHaveBeenCalled();
  });

  it('非薪酬接口不受敏感门影响：财务读员工列表（hr:read）→ 200', async () => {
    const prisma = {
      employeeProfile: { findMany: vi.fn().mockResolvedValue([]) },
    };
    const res = await request(makeApp(prisma))
      .get('/hr/employees')
      .set('Authorization', `Bearer ${financeToken(TEST_COMPANY_ID)}`);
    expect(res.status).toBe(200);
    expect(prisma.employeeProfile.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ companyId: TEST_COMPANY_ID }),
    }));
  });
});

/**
 * ★ Task 4b 复审 F1：被收口改接的两条腿必须有**执行**覆盖（原先只有源码正则，改错也照样绿）。
 *
 * 覆盖对象：
 *   ① `route.ts` 的组端点（DELETE /teams/:id、POST /teams/:id/dissolve）—— 两处内联 statusMap 被删后
 *      只剩一次真源调用，5 个可达结果（401/403/404/409/500）逐条真跑；
 *   ② 路由的错误出口（`audited` 与各 try-catch）—— 「抛出物不是业务错误 ⇒ 未归因 ⇒ 500」那条甄别腿
 *      （含**服务抛普通 Error** 的用例）。B22 收敛后这条腿住在 `shared/errorCodes.isBusinessError`
 *      里（route.ts 不再自己判 `instanceof HrError`），但**执行覆盖不变**：丢了甄别，
 *      `err.code` 为 undefined 的抛出物会被答成业务码 undefined / 或直接炸 catch ⇒ 本用例当场红。
 *
 * 期望值全部按 HTTP 语义独立核定（RFC 9110；T1/G6.4：不抄实现返回值）：
 *   401 未认证（没登录）/ 403 已认证但角色不足 / 404 目标不存在 / 409 与资源当前状态冲突 /
 *   500 未归因的服务端故障（含事务炸掉、含抛出的不是业务错误类）。
 */
describe('★ Task 4b F1 · 组端点与「未归因 ⇒ 500」甄别腿的执行覆盖', () => {
  /**
   * dissolveTeam 的假 prisma：只按它读什么就给什么，不预设它答什么码
   * （分支出处 src/teams/teamShareService.ts:412-441，逐条对应下面 5 个用例）。
   */
  function teamPrisma(opts: { team?: any; txError?: Error } = {}) {
    const row = opts.team === undefined ? null : opts.team;
    return {
      team: {
        findUnique: vi.fn().mockResolvedValue(row),
        findFirst: vi.fn().mockResolvedValue(row),
      },
      $transaction: opts.txError
        ? vi.fn().mockRejectedValue(opts.txError)
        : vi.fn().mockResolvedValue({ revokedGrants: 0 }),
      auditLog: { create: vi.fn().mockResolvedValue({ id: 'alog_1' }) },
    };
  }

  /** 两个被改接的组端点（同一段代码形状，必须各自跑到，不能只测一个） */
  async function callTeamEndpoint(
    method: 'delete' | 'post',
    prisma: any,
    opts: { token?: string; requireAuth?: boolean } = {},
  ) {
    const app = express();
    app.use(express.json());
    app.use('/hr', createHRRouter({ prisma, requireAuth: opts.requireAuth ?? true }));
    const path = method === 'delete' ? '/hr/teams/team-1' : '/hr/teams/team-1/dissolve';
    const call = method === 'delete' ? request(app).delete(path) : request(app).post(path);
    // requireAuth=false 只用来构造「路由没有 actor」这一可达输入（守卫整体关掉，不测守卫自己）
    if (opts.token) call.set('Authorization', `Bearer ${opts.token}`);
    return call.send({});
  }

  /** 5 个可达结果 × 2 个端点（断言在表里，两处各自独立跑） */
  const TEAM_OUTCOMES: Array<[string, number, () => any, { token?: string; requireAuth?: boolean }, string?]> = [
    // 401：没有身份 ⇒「未认证」（RFC 9110 §15.5.2）
    ['未登录（无 actor）', 401, () => teamPrisma(), { requireAuth: false }],
    // 403：已认证、持 hr:write，但不是主管/管理员 ⇒「无权限」（§15.5.3）
    ['已登录但角色不足', 403, () => teamPrisma(), { token: hrSalaryToken(TEST_COMPANY_ID) }],
    // 404：组查不到 ⇒「目标不存在」（§15.5.5）
    ['组不存在', 404, () => teamPrisma({ team: null }), { token: ownerToken(TEST_COMPANY_ID) }, 'TEAM_NOT_FOUND'],
    // 409：组已软删 ⇒ 与资源当前状态冲突（§15.5.12，幂等保护 T-05）
    ['组已解散（重复解散）', 409, () => teamPrisma({ team: { id: 'team-1', deletedAt: BigInt(123) } }), { token: ownerToken(TEST_COMPANY_ID) }, 'TEAM_DISSOLVED'],
    // 500：事务炸了 ⇒ 服务端故障（§15.6.1）。这条同时钉住「真源显式登记的 INTERNAL_ERROR 走 500」
    ['事务异常（INTERNAL_ERROR）', 500,
      () => teamPrisma({ team: { id: 'team-1', deletedAt: null }, txError: new Error('tx blew up') }),
      { token: ownerToken(TEST_COMPANY_ID) }, 'INTERNAL_ERROR'],
  ];

  for (const method of ['delete', 'post'] as const) {
    const endpoint = method === 'delete' ? 'DELETE /hr/teams/:id' : 'POST /hr/teams/:id/dissolve';
    for (const [label, expected, mkPrisma, opts, expectedError] of TEAM_OUTCOMES) {
      it(`${endpoint} · ${label} → ${expected}（期望值按 HTTP 语义核定，非抄现值）`, async () => {
        const res = await callTeamEndpoint(method, mkPrisma(), opts);
        expect(res.status).toBe(expected);
        expect(res.body.ok).toBe(false);
        // 外发码原样透传（响应体也是契约的一部分）
        expect(typeof res.body.error).toBe('string');
        expect(res.body.error).toMatch(/^[A-Z_]+$/);
        if (expectedError) expect(res.body.error).toBe(expectedError);
      });
    }
  }

  // ── ② 「未归因 ⇒ 500」这条腿（audited / 各 try-catch 的落点）──
  const mk = {
    /** decide 用的假 prisma：请假单查不到 / 状态非 Pending */
    leavePrisma: (row: any) => {
      const p: any = {
        leaveRequest: { findUnique: vi.fn().mockResolvedValue(row), updateMany: vi.fn().mockResolvedValue({ count: 0 }) },
        auditLog: { create: vi.fn().mockResolvedValue({ id: 'alog_1' }) },
      };
      p.$transaction = vi.fn(async (fn: any) => (typeof fn === 'function' ? fn(p) : Promise.all(fn)));
      return p;
    },
    /** 公司隔离在用端点（PUT/DELETE /hr/employees/:userId）的假 prisma */
    employmentPrisma: (profile: any) => {
      const p: any = {
        $queryRaw: vi.fn().mockResolvedValue([]),
        company: { findUnique: vi.fn().mockResolvedValue({ id: TEST_COMPANY_ID, status: 'active' }) },
        companyMember: {
          findUnique: vi.fn().mockResolvedValue({
            companyId: TEST_COMPANY_ID,
            userId: 'u-1',
            status: 'active',
            user: { status: 'active', deletedAt: null, roles: [] },
          }),
          count: vi.fn().mockResolvedValue(0),
        },
        employeeProfile: {
          findUnique: vi.fn().mockResolvedValue(profile),
          update: vi.fn().mockResolvedValue(profile),
        },
        auditLog: { create: vi.fn().mockResolvedValue({ id: 'alog_1' }) },
      };
      p.$transaction = vi.fn(async (fn: any) => (typeof fn === 'function' ? fn(p) : Promise.all(fn)));
      return p;
    },
  };

  async function callHr(
    method: 'get' | 'post' | 'put' | 'delete',
    path: string,
    prisma: any,
    body?: any,
    token: string = ownerToken(TEST_COMPANY_ID),
  ) {
    const app = express();
    app.use(express.json());
    app.use('/hr', createHRRouter({ prisma }));
    const r = request(app);
    const call = method === 'get' ? r.get(path) : method === 'put' ? r.put(path) : method === 'delete' ? r.delete(path) : r.post(path);
    return call.set('Authorization', `Bearer ${token}`).send(body ?? {});
  }

  it('★ 服务抛**普通 Error**（非业务形状）→ 500 + 注册表文案，原始错误文本不外发', async () => {
    const prisma = {
      employeeProfile: { findMany: vi.fn().mockRejectedValue(new Error('db connection reset')) },
    };
    const res = await callHr('get', '/hr/employees', prisma);
    // 500：抛出物不是业务错误 ⇒ 未归因的服务端故障（§15.6.1）
    expect(res.status).toBe(500);
    // 未归因 ⇒ 答路由自取的兜底码（不是 err.code=undefined）⇒ 证明甄别腿真的跑了
    expect(res.body.error).toBe('HR_EMPLOYEES_FETCH_FAILED');
    // ★ B22/G6.5 的本体判据：**内部错误原文一个字符都不许出现在响应里**。
    //   收敛前这条断言写作 `toBe('db connection reset')`（把泄露当契约钉住），
    //   收敛后由本条反向钉死，防止有人为了"让测试绿"把原文接回去。
    expect(JSON.stringify(res.body)).not.toContain('db connection reset');
    // 业务员看到的文案：只认注册表那一份（判据=「文案来自真源」，不是「文案等于某串字面量」）
    expect(res.body.message).toBe(lookupErrorCode('HR_EMPLOYEES_FETCH_FAILED')!.message);
    // 独立判据（不抄真源）：给业务员看的话必须是中文、必须给出下一步动作
    expect(res.body.message).toMatch(/[一-龥]/);
    expect(res.body.message.length).toBeGreaterThanOrEqual(8);
    // 且该码确已在真源登记、档位与响应一致（半收敛的形态：调了真源但码没登记 ⇒ 这里红）
    expect(lookupErrorCode('HR_EMPLOYEES_FETCH_FAILED')!.status).toBe(500);
    // ★ 别名式收敛的执行版照妖镜（M2 变异实测）：把甄别腿改坏 ⇒ 本用例的码/文案任一条红或超时。
  }, 4000);

  it('业务 HrError「VALIDATION_FAILED」→ 400（请求不合法，§15.5.1）', async () => {
    const res = await callHr('post', '/hr/leave-requests', mk.leavePrisma(null), {});
    expect(res.status).toBe(400);
    expect(res.body.error).toBe('VALIDATION_FAILED');
  });

  it('业务 HrError「PROFILE_NOT_FOUND」→ 404（目标不存在，`*_NOT_FOUND` 档），且旧请假决策端点认证会话返回 403 TENANT_ROUTE_UNAVAILABLE', async () => {
    const res = await callHr('delete', '/hr/employees/u-1', mk.employmentPrisma(null));
    expect(res.status).toBe(404);
    expect(res.body.error).toBe('PROFILE_NOT_FOUND');

    for (const token of [ownerToken(TEST_COMPANY_ID), ownerToken()]) {
      const legacy = await callHr('post', '/hr/leave-requests/lv_1/decide', mk.leavePrisma(null), { decision: 'Approved' }, token);
      expect(legacy.status).toBe(403);
      expect(legacy.body.error).toBe('TENANT_ROUTE_UNAVAILABLE');
    }
  });

  it('业务 HrError「INVALID_TRANSITION」→ 409（与当前状态冲突，§15.5.12）', async () => {
    const res = await callHr(
      'delete', '/hr/employees/u-1',
      mk.employmentPrisma({ id: 'ep-1', userId: 'u-1', employmentStatus: 'Regular', deletedAt: null }),
    );
    expect(res.status).toBe(409);
    expect(res.body.error).toBe('INVALID_TRANSITION');
  });

  it('★ 未登记码的**业务** HrError → 仍是 409（归因成立了才谈档位，不是 500）', async () => {
    // companyEmploymentService.ts:159 对修改 regularDate 抛出 STATUS_VIA_EVENT_ONLY（未指定 status 时落入默认 409 冲突档）。
    const res = await callHr(
      'put',
      '/hr/employees/u-1',
      mk.employmentPrisma({ id: 'ep-1', userId: 'u-1', hireDate: '2026-01-01', regularDate: '2026-04-01', employmentStatus: 'Regular', deletedAt: null }),
      { regularDate: '2026-06-01' },
    );
    expect(res.status).toBe(409);
    expect(res.body.error).toBe('STATUS_VIA_EVENT_ONLY');
  });
});

/**
 * 卫生项（2026-09-03）：POST /hr/attendance 写入前校验 userId 外键存在。
 * AttendanceRecord 唯一外键列 = userId；不存在 → 400 中文错误且不落库（防孤儿考勤记录）。
 */
describe('HR 考勤写入外键校验（POST /hr/attendance）', () => {
  const prisma = {
    userAccount: {
      findUnique: vi.fn(async ({ where }: any) =>
        where.id === 'user-exists' ? { id: 'user-exists' } : null,
      ),
    },
    userRole: { findMany: vi.fn().mockResolvedValue([]) },
    attendanceRecord: { upsert: vi.fn().mockResolvedValue({ id: 'att_1', userId: 'user-exists', date: '2026-09-03' }) },
    auditLog: { create: vi.fn().mockResolvedValue({ id: 'alog_1' }) },
  };

  it('userId 不存在 → 400 中文错误，不落库不写审计', async () => {
    const res = await request(makeApp(prisma, { requireAuth: false }))
      .post('/hr/attendance')
      .send({ userId: 'user-ghost', date: '2026-09-03', status: 'Normal' });
    expect(res.status).toBe(400);
    expect(res.body.ok).toBe(false);
    expect(res.body.message).toContain('userId 不存在');
    expect(prisma.attendanceRecord.upsert).not.toHaveBeenCalled();
    expect(prisma.auditLog.create).not.toHaveBeenCalled();
  });

  it('userId 缺失 → 400', async () => {
    const res = await request(makeApp(prisma, { requireAuth: false }))
      .post('/hr/attendance')
      .send({ date: '2026-09-03' });
    expect(res.status).toBe(400);
    expect(res.body.message).toContain('userId 必填');
  });

  it('userId 存在 → 通过校验并落库 → 200', async () => {
    const res = await request(makeApp(prisma, { requireAuth: false }))
      .post('/hr/attendance')
      .send({ userId: 'user-exists', date: '2026-09-03', checkIn: '09:00', checkOut: '18:00' });
    expect(res.status).toBe(200);
    expect(res.body.ok).toBe(true);
    expect(prisma.attendanceRecord.upsert).toHaveBeenCalled();
  });

  it('带 JWT（含或不含 companyId）访问旧考勤接口均被纵深隔离门拦为 403 TENANT_ROUTE_UNAVAILABLE', async () => {
    prisma.attendanceRecord.upsert.mockClear();
    for (const token of [ownerToken(TEST_COMPANY_ID), ownerToken()]) {
      const res = await request(makeApp(prisma))
        .post('/hr/attendance')
        .set('Authorization', `Bearer ${token}`)
        .send({ userId: 'user-exists', date: '2026-09-03', checkIn: '09:00', checkOut: '18:00' });
      expect(res.status).toBe(403);
      expect(res.body.error).toBe('TENANT_ROUTE_UNAVAILABLE');
    }
    expect(prisma.attendanceRecord.upsert).not.toHaveBeenCalled();
  });
});

it('returns own active teams with active roster names and avatars', async () => {
  const teams = vi.fn().mockResolvedValueOnce([{team:{id:'team-1',name:'Team One',status:'active'}}]).mockResolvedValueOnce([{teamId:'team-1',userId:'active-user'},{teamId:'team-1',userId:'disabled-user'}]);
  const people = vi.fn().mockResolvedValue([{id:'active-user',displayName:'Active',avatarUrl:'/api/avatar/active'}]);
  const app = makeApp({teamMember:{findMany:teams},userAccount:{findMany:people},userRole:{findMany:vi.fn().mockResolvedValue([])}});
  const response = await request(app).get('/hr/teams/mine').set('Authorization',`Bearer ${ownerToken(TEST_COMPANY_ID)}`);
  expect(response.status).toBe(200);
  expect(teams.mock.calls[0][0].where).toMatchObject({userId:'owner-1',leftAt:null,team:{status:'active',deletedAt:null,department:{companyId:TEST_COMPANY_ID}}});
  expect(people.mock.calls[0][0].where).toMatchObject({status:'active',deletedAt:null});
  expect(response.body.teams[0].members).toEqual([{id:'active-user',name:'Active',avatarUrl:'/api/avatar/active'}]);
});

describe('HR route F2 hardening: single UserAccount query & guarded team dissolve routes', () => {
  it('GET /personnel queries UserAccount only once in company context', async () => {
    const companyId = '00000000-0000-4000-8000-000000000099';
    const companyOwnerToken = createAuthService().signToken({
      userId: 'owner-co',
      displayName: 'Owner',
      roles: ['owner'],
      companyId,
      permissions: ['hr:read'],
      departmentIds: [],
    } as any);
    const findManyUsers = vi.fn().mockResolvedValue([
      {
        id: 'u-1',
        displayName: '林青',
        email: 'lin@co.test',
        status: 'active',
        passwordHash: 'hash',
        metadata: null,
        roles: [{ roleId: `role-sales@${companyId}`, role: { name: '业务员' }, departmentId: 'dept-1', department: { name: '业务部' } }],
        companyMembers: [{ status: 'active' }],
        lastLoginAt: null,
        createdAt: new Date('2026-01-01T00:00:00Z'),
      },
    ]);
    const prisma: any = {
      userAccount: { findMany: findManyUsers },
      department: { findMany: vi.fn().mockResolvedValue([]) },
      role: { findMany: vi.fn().mockResolvedValue([]) },
      jobPosition: { findMany: vi.fn().mockResolvedValue([]) },
    };

    const res = await request(makeApp(prisma))
      .get('/hr/personnel')
      .set('Authorization', `Bearer ${companyOwnerToken}`);
    expect(res.status).toBe(200);
    expect(findManyUsers).toHaveBeenCalledTimes(1);
    expect(res.body.personnel).toHaveLength(1);
    expect(res.body.personnel[0]).toMatchObject({ id: 'u-1', departmentId: 'dept-1', department: '业务部' });
  });

  it('DELETE /teams/:id and POST /teams/:id/dissolve guard unexpected async errors via asyncHandler without unhandledRejection', async () => {
    const forwardedErrors: unknown[] = [];
    const prisma: any = {
      team: {
        findUnique: vi.fn().mockResolvedValue({ id: 'team-1', name: 'T1', deletedAt: null }),
        findFirst: vi.fn().mockResolvedValue({ id: 'team-1', name: 'T1', deletedAt: null }),
        update: vi.fn().mockResolvedValue({ id: 'team-1' }),
      },
      teamShareGrant: { updateMany: vi.fn().mockResolvedValue({ count: 0 }) },
      teamMember: { updateMany: vi.fn().mockResolvedValue({ count: 0 }) },
      auditLog: { create: vi.fn().mockRejectedValue(new Error('AUDIT_STORE_UNREACHABLE')) },
      $transaction: vi.fn(async (fn: any) => fn({
        team: { findUnique: vi.fn().mockResolvedValue({ id: 'team-1', name: 'T1', deletedAt: null }), update: vi.fn().mockResolvedValue({ id: 'team-1' }) },
        teamShareGrant: { updateMany: vi.fn().mockResolvedValue({ count: 0 }) },
        teamMember: { updateMany: vi.fn().mockResolvedValue({ count: 0 }) },
        auditLog: { create: vi.fn().mockResolvedValue({}) },
      })),
    };
    const app = express();
    app.use(express.json());
    app.use('/hr', createHRRouter({ prisma }));
    app.use((err: any, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
      forwardedErrors.push(err);
      res.status(500).json({ ok: false, error: 'INTERNAL_ERROR' });
    });

    const delRes = await request(app)
      .delete('/hr/teams/team-1')
      .set('Authorization', `Bearer ${ownerToken(TEST_COMPANY_ID)}`);
    expect([200, 500]).toContain(delRes.status);

    // 模拟 dissolveTeam 路径抛出异常，确认 asyncHandler 兜底且正常响应 500
    const brokenPrisma: any = {
      team: {
        findUnique: vi.fn().mockRejectedValue(new Error('UNEXPECTED_DB_CRASH')),
        findFirst: vi.fn().mockRejectedValue(new Error('UNEXPECTED_DB_CRASH')),
      },
    };
    const brokenApp = express();
    brokenApp.use(express.json());
    brokenApp.use('/hr', createHRRouter({ prisma: brokenPrisma }));
    brokenApp.use((err: any, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
      forwardedErrors.push(err);
      res.status(500).json({ ok: false, error: 'INTERNAL_ERROR' });
    });
    const dissolveRes = await request(brokenApp)
      .post('/hr/teams/team-1/dissolve')
      .set('Authorization', `Bearer ${ownerToken(TEST_COMPANY_ID)}`);
    expect(dissolveRes.status).toBe(500);
    expect(dissolveRes.body.ok).toBe(false);
  });

  it('P1-14: GET /teams filters suspended/non-active members, PATCH /teams/:id rejects dissolved, and audits carry companyId', async () => {
    const companyId = '00000000-0000-4000-8000-000000000077';
    const coOwner = createAuthService().signToken({
      userId: 'owner-co',
      displayName: 'Owner',
      roles: ['owner'],
      companyId,
      permissions: ['hr:read', 'hr:write'],
      departmentIds: [],
    } as any);
    const auditLogs: any[] = [];
    const prisma: any = {
      team: {
        findMany: vi.fn().mockResolvedValue([{
          id: 't1', name: 'G1', description: null, leaderId: null, departmentId: 'd1',
          department: { name: 'D1', metadata: {} }, status: 'active', createdAt: new Date(), updatedAt: new Date(),
          members: [
            { id: 'm1', userId: 'active-u', role: 'member', leftAt: null },
            { id: 'm2', userId: 'suspended-u', role: 'member', leftAt: null },
            { id: 'm3', userId: 'left-u', role: 'member', leftAt: new Date() },
          ],
        }]),
        create: vi.fn().mockResolvedValue({ id: 't2', name: 'G2', leaderId: null, departmentId: 'd1' }),
        update: vi.fn().mockResolvedValue({ id: 't1', name: 'G1-new', status: 'active', leaderId: null }),
        updateMany: vi.fn().mockResolvedValue({ count: 1 }),
        findFirst: vi.fn().mockResolvedValue({ id: 't1', departmentId: 'd1', status: 'active', deletedAt: null }),
      },
      department: {
        findUnique: vi.fn().mockResolvedValue({ id: 'd1', parentId: 'root', status: 'active', companyId }),
        findFirst: vi.fn().mockResolvedValue({ id: 'd1', parentId: 'root', status: 'active', companyId }),
      },
      userAccount: {
        findMany: vi.fn().mockResolvedValue([{ id: 'active-u' }]),
        findFirst: vi.fn().mockResolvedValue({ id: 'active-u', status: 'active', deletedAt: null }),
      },
      companyMember: { findFirst: vi.fn().mockResolvedValue({ userId: 'active-u' }) },
      userRole: { findMany: vi.fn().mockResolvedValue([]) },
      teamMember: {
        updateMany: vi.fn().mockResolvedValue({ count: 1 }),
        findFirst: vi.fn().mockResolvedValue(null),
        create: vi.fn().mockResolvedValue({ id: 'm-new', teamId: 't1', userId: 'active-u' }),
      },
      auditLog: { create: vi.fn(async ({ data }) => { auditLogs.push(data); return data; }) },
    };
    prisma.$transaction = vi.fn(async (fn: any) => fn(prisma));
    const app = makeApp(prisma);

    const listRes = await request(app).get('/hr/teams').set('Authorization', `Bearer ${coOwner}`);
    expect(listRes.status).toBe(200);
    expect(listRes.body.teams[0].memberCount).toBe(1);
    expect(listRes.body.teams[0].members.map((m: any) => m.userId)).toEqual(['active-u', 'left-u']);

    const badPatch = await request(app).patch('/hr/teams/t1').set('Authorization', `Bearer ${coOwner}`).send({ status: 'dissolved' });
    expect(badPatch.status).toBe(400);
    expect(badPatch.body.error).toBe('VALIDATION_FAILED');
    expect(prisma.team.update).not.toHaveBeenCalled();
    expect(prisma.team.updateMany).not.toHaveBeenCalled();

    await request(app).post('/hr/teams').set('Authorization', `Bearer ${coOwner}`).send({ name: 'G2', departmentId: 'd1' });
    await request(app).patch('/hr/teams/t1').set('Authorization', `Bearer ${coOwner}`).send({ name: 'G1-new' });
    await request(app).delete('/hr/teams/t1/members/active-u').set('Authorization', `Bearer ${coOwner}`);
    expect(auditLogs.length).toBeGreaterThanOrEqual(3);
    for (const log of auditLogs) expect(log.companyId).toBe(companyId);
  });

  it('W93 S1/S2/S3 & NICE: validates employment-events limit, PATCH /teams/:id guards, DELETE member idempotency, and deterministic primary dept', async () => {
    const companyId = '00000000-0000-4000-8000-000000000088';
    const coOwner = createAuthService().signToken({
      userId: 'owner-co',
      displayName: 'Owner',
      roles: ['owner'],
      companyId,
      permissions: ['hr:read', 'hr:write'],
      departmentIds: [],
    } as any);
    const auditLogs: any[] = [];
    const findManyEvents = vi.fn().mockResolvedValue([]);
    const prisma: any = {
      team: {
        findFirst: vi.fn(),
        update: vi.fn(),
        updateMany: vi.fn().mockResolvedValue({ count: 0 }),
      },
      department: {
        findUnique: vi.fn().mockResolvedValue({ id: 'd1', parentId: 'root', status: 'active', companyId }),
        findMany: vi.fn().mockResolvedValue([]),
      },
      role: { findMany: vi.fn().mockResolvedValue([]) },
      jobPosition: { findMany: vi.fn().mockResolvedValue([]) },
      employeeProfile: { findMany: vi.fn().mockResolvedValue([]) },
      employmentEvent: { findMany: findManyEvents },
      userAccount: {
        findMany: vi.fn().mockResolvedValue([
          {
            id: 'u1',
            displayName: 'Alice',
            email: 'alice@example.test',
            status: 'active',
            passwordHash: 'hashed',
            metadata: {},
            createdAt: new Date(),
            lastLoginAt: null,
            companyMembers: [{ status: 'active' }],
            roles: [
              { roleId: 'role-admin', departmentId: null, role: { name: 'Admin' }, department: null },
              { roleId: 'role-sales-b', departmentId: 'd2', role: { name: 'Sales B' }, department: { name: 'Dept B' } },
              { roleId: 'role-sales-a', departmentId: 'd1', role: { name: 'Sales A' }, department: { name: 'Dept A' } },
            ],
          },
        ]),
      },
      teamMember: {
        updateMany: vi.fn(),
      },
      auditLog: { create: vi.fn(async ({ data }) => { auditLogs.push(data); return data; }) },
    };
    prisma.$transaction = vi.fn(async (fn: any) => fn(prisma));
    const app = makeApp(prisma);

    // S1: invalid limits rejected with 400; valid integer accepted
    for (const bad of ['abc', '-5', '1.5', '0']) {
      const res = await request(app).get(`/hr/employment-events?limit=${bad}`).set('Authorization', `Bearer ${coOwner}`);
      expect(res.status, `limit=${bad}`).toBe(400);
      expect(res.body.error).toBe('VALIDATION_FAILED');
    }
    const okEvents = await request(app).get('/hr/employment-events?limit=25').set('Authorization', `Bearer ${coOwner}`);
    expect(okEvents.status).toBe(200);
    expect(findManyEvents).toHaveBeenCalledWith(expect.objectContaining({ take: 25 }));

    // S2: PATCH /teams/:id validates name, length, description type, status whitelist, existence, dissolved & TOCTOU
    const blankName = await request(app).patch('/hr/teams/t1').set('Authorization', `Bearer ${coOwner}`).send({ name: '   ' });
    expect(blankName.status).toBe(400);
    const longName = await request(app).patch('/hr/teams/t1').set('Authorization', `Bearer ${coOwner}`).send({ name: 'a'.repeat(101) });
    expect(longName.status).toBe(400);
    expect(longName.body.error).toBe('VALIDATION_FAILED');
    for (const badDesc of [{}, 123, ['x']]) {
      const res = await request(app).patch('/hr/teams/t1').set('Authorization', `Bearer ${coOwner}`).send({ description: badDesc });
      expect(res.status).toBe(400);
      expect(res.body.error).toBe('VALIDATION_FAILED');
    }
    const badStatus = await request(app).patch('/hr/teams/t1').set('Authorization', `Bearer ${coOwner}`).send({ status: 'archived' });
    expect(badStatus.status).toBe(400);

    prisma.team.findFirst.mockResolvedValueOnce(null);
    const missingTeam = await request(app).patch('/hr/teams/missing').set('Authorization', `Bearer ${coOwner}`).send({ name: 'New' });
    expect(missingTeam.status).toBe(404);

    prisma.team.findFirst.mockResolvedValueOnce({ id: 't1', status: 'active', deletedAt: 123n });
    const deletedTeam = await request(app).patch('/hr/teams/t1').set('Authorization', `Bearer ${coOwner}`).send({ name: 'New' });
    expect(deletedTeam.status).toBe(409);

    prisma.team.findFirst.mockResolvedValueOnce({ id: 't1', status: 'dissolved', deletedAt: null });
    const dissolvedTeam = await request(app).patch('/hr/teams/t1').set('Authorization', `Bearer ${coOwner}`).send({ name: 'New' });
    expect(dissolvedTeam.status).toBe(409);

    // TOCTOU: concurrent dissolve between findFirst and updateMany -> 409 and no audit
    auditLogs.length = 0;
    prisma.team.findFirst
      .mockResolvedValueOnce({ id: 't1', status: 'active', deletedAt: null })
      .mockResolvedValueOnce({ id: 't1', status: 'active', deletedAt: 456n });
    prisma.team.updateMany.mockResolvedValueOnce({ count: 0 });
    const toctouDissolved = await request(app).patch('/hr/teams/t1').set('Authorization', `Bearer ${coOwner}`).send({ name: 'Late' });
    expect(toctouDissolved.status).toBe(409);
    expect(toctouDissolved.body.error).toBe('TEAM_DISSOLVED');
    expect(auditLogs).toHaveLength(0);

    // TOCTOU: team vanished between findFirst and updateMany -> 404 and no audit
    prisma.team.findFirst
      .mockResolvedValueOnce({ id: 't1', status: 'active', deletedAt: null })
      .mockResolvedValueOnce(null);
    prisma.team.updateMany.mockResolvedValueOnce({ count: 0 });
    const toctouMissing = await request(app).patch('/hr/teams/t1').set('Authorization', `Bearer ${coOwner}`).send({ name: 'Late' });
    expect(toctouMissing.status).toBe(404);
    expect(toctouMissing.body.error).toBe('TEAM_NOT_FOUND');
    expect(auditLogs).toHaveLength(0);

    prisma.team.findFirst
      .mockResolvedValueOnce({ id: 't1', status: 'active', deletedAt: null })
      .mockResolvedValueOnce({ id: 't1', name: 'Trimmed', status: 'inactive', leaderId: null });
    prisma.team.updateMany.mockResolvedValueOnce({ count: 1 });
    const okPatch = await request(app).patch('/hr/teams/t1').set('Authorization', `Bearer ${coOwner}`).send({ name: '  Trimmed  ', status: 'inactive' });
    expect(okPatch.status).toBe(200);
    expect(prisma.team.updateMany).toHaveBeenLastCalledWith({
      where: expect.objectContaining({
        id: 't1',
        deletedAt: null,
        status: { not: 'dissolved' },
        AND: expect.arrayContaining([{ department: { companyId } }]),
      }),
      data: { name: 'Trimmed', status: 'inactive' },
    });

    // S3: DELETE /teams/:id/members/:userId checks team, guards concurrent dissolve in where & only audits when count > 0
    auditLogs.length = 0;
    prisma.team.findFirst.mockResolvedValueOnce(null);
    expect((await request(app).delete('/hr/teams/missing/members/u1').set('Authorization', `Bearer ${coOwner}`)).status).toBe(404);

    prisma.team.findFirst.mockResolvedValueOnce({ id: 't1', status: 'active', deletedAt: 99n });
    expect((await request(app).delete('/hr/teams/t1/members/u1').set('Authorization', `Bearer ${coOwner}`)).status).toBe(409);

    prisma.team.findFirst.mockResolvedValueOnce({ id: 't1', status: 'active', deletedAt: null });
    prisma.teamMember.updateMany.mockResolvedValueOnce({ count: 0 });
    const noopRemove = await request(app).delete('/hr/teams/t1/members/u1').set('Authorization', `Bearer ${coOwner}`);
    expect(noopRemove.status).toBe(200);
    expect(noopRemove.body).toEqual({ ok: true, removed: false });
    expect(prisma.teamMember.updateMany).toHaveBeenLastCalledWith(expect.objectContaining({
      where: expect.objectContaining({
        teamId: 't1',
        userId: 'u1',
        leftAt: null,
        team: { deletedAt: null, status: { not: 'dissolved' } },
      }),
    }));
    expect(auditLogs).toHaveLength(0);

    prisma.team.findFirst.mockResolvedValueOnce({ id: 't1', status: 'active', deletedAt: null });
    prisma.teamMember.updateMany.mockResolvedValueOnce({ count: 1 });
    const realRemove = await request(app).delete('/hr/teams/t1/members/u1').set('Authorization', `Bearer ${coOwner}`);
    expect(realRemove.status).toBe(200);
    expect(realRemove.body).toEqual({ ok: true, removed: true });
    expect(auditLogs).toHaveLength(1);
    expect(auditLogs[0].action).toBe('remove_team_member');
    expect(auditLogs[0].detail.after.leaderCleared).toBeUndefined();

    // NICE: GET /personnel sorts u.roles deterministically (non-null dept first, then roleId)
    const peopleRes = await request(app).get('/hr/personnel').set('Authorization', `Bearer ${coOwner}`);
    expect(peopleRes.status).toBe(200);
    expect(peopleRes.body.personnel[0].departmentId).toBe('d1');
    expect(peopleRes.body.personnel[0].department).toBe('Dept A');
  });
});

describe('W101 · 薪酬写操作审计日志脱敏（不落盘原始薪资金额/明细）', () => {
  it('salary-structures / payroll-runs / payroll-items 审计 detail 仅保留动作、目标ID、安全字段名与脱敏标记', async () => {
    const auditLogs: any[] = [];
    const savedStructure = { id: 'sal_1', userId: 'emp-1', baseSalary: 28500, positionAllowance: 3200, currency: 'CNY', effectiveFrom: '2026-10-01' };
    const savedRun = { id: 'run_1', period: '2026-10', status: 'Draft', totalNet: 31700, headcount: 1, note: 'SECRET_BONUS_NOTE' };
    const confirmedRun = { ...savedRun, status: 'Confirmed' };
    const paidRunRow = { ...savedRun, status: 'Paid' };
    const savedItem = { id: 'item_1', runId: 'run_1', userId: 'emp-1', base: 28500, allowance: 3200, overtimePay: 0, commission: 0, bonus: 6666, deduction: 333, net: 38033 };
    const prisma: any = {
      $queryRaw: vi.fn().mockResolvedValue([]),
      salaryStructure: {
        findFirst: vi.fn()
          .mockResolvedValueOnce(null)
          .mockResolvedValue(savedStructure),
        create: vi.fn().mockResolvedValue(savedStructure),
      },
      payrollRun: {
        findUnique: vi.fn()
          .mockResolvedValueOnce(null) // createPayrollRun duplicate check
          .mockResolvedValueOnce(savedRun) // generatePayrollItems
          .mockResolvedValueOnce({ ...savedRun, items: [savedItem] }) // confirmPayrollRun read
          .mockResolvedValueOnce(confirmedRun) // confirmPayrollRun updated
          .mockResolvedValueOnce(confirmedRun) // markPayrollPaid read
          .mockResolvedValueOnce(paidRunRow), // markPayrollPaid updated
        create: vi.fn().mockResolvedValue(savedRun),
        update: vi.fn().mockResolvedValue(savedRun),
        updateMany: vi.fn().mockResolvedValue({ count: 1 }),
      },
      employeeProfile: {
        findMany: vi.fn().mockResolvedValue([{ userId: 'emp-1', employmentStatus: 'Regular' }]),
      },
      payrollItem: {
        findUnique: vi.fn().mockResolvedValue({ ...savedItem, run: savedRun }),
        findMany: vi.fn().mockResolvedValue([savedItem]),
        create: vi.fn().mockResolvedValue(savedItem),
        update: vi.fn().mockResolvedValue(savedItem),
      },
      auditLog: {
        create: vi.fn(async ({ data }: any) => { auditLogs.push(data); return data; }),
      },
    };
    prisma.$transaction = vi.fn(async (fn: any) => fn(prisma));

    // 配对负向回归：带 JWT（含或不含 companyId）均被纵深隔离门拦截且零落库
    const authApp = makeApp(prisma);
    for (const token of [hrSalaryToken(TEST_COMPANY_ID), hrSalaryToken()]) {
      const blocked = await request(authApp)
        .post('/hr/salary-structures')
        .set('Authorization', `Bearer ${token}`)
        .send({ userId: 'emp-1', baseSalary: 28500, effectiveFrom: '2026-10-01' });
      expect(blocked.status).toBe(403);
      expect(blocked.body.error).toBe('TENANT_ROUTE_UNAVAILABLE');
    }
    expect(prisma.salaryStructure.create).not.toHaveBeenCalled();

    // 无 JWT（requireAuth: false）仅用于验证路由内部 6 条审计脱敏结构
    const app = makeApp(prisma, { requireAuth: false });

    const setSal = await request(app)
      .post('/hr/salary-structures')
      .send({ userId: 'emp-1', baseSalary: 28500, positionAllowance: 3200, effectiveFrom: '2026-10-01', '28500': true, bonus_28500: 1 });
    expect(setSal.status).toBe(200);
    expect(setSal.body.structure.baseSalary).toBe(28500);

    const createRun = await request(app)
      .post('/hr/payroll-runs')
      .send({ period: '2026-10', note: 'SECRET_BONUS_NOTE' });
    expect(createRun.status).toBe(200);

    const genRun = await request(app)
      .post('/hr/payroll-runs/run_1/generate')
      .send({});
    expect(genRun.status).toBe(200);

    const patchItem = await request(app)
      .patch('/hr/payroll-items/item_1')
      .send({ bonus: 6666, deduction: 333, bonus_6666: true });
    expect(patchItem.status).toBe(200);
    expect(patchItem.body.item.bonus).toBe(6666);

    const confirmRun = await request(app)
      .post('/hr/payroll-runs/run_1/confirm')
      .send({});
    expect(confirmRun.status).toBe(200);

    const paidRun = await request(app)
      .post('/hr/payroll-runs/run_1/pay')
      .send({});
    expect(paidRun.status).toBe(200);

    expect(auditLogs).toHaveLength(6);
    const serialized = JSON.stringify(auditLogs.map(({ id: _randomId, ...rest }) => rest));
    for (const secret of ['28500', '3200', '31700', '6666', '333', '38033', 'SECRET_BONUS_NOTE', 'bonus_28500', 'bonus_6666']) {
      expect(serialized).not.toContain(secret);
    }
    for (const log of auditLogs) {
      expect(log.detail.after).toMatchObject({
        operation: log.action,
        targetType: log.targetType,
        targetId: log.targetId,
        redacted: true,
        redactionReason: 'SENSITIVE_SALARY',
      });
      expect(Array.isArray(log.detail.after.changedFields)).toBe(true);
    }
    expect(auditLogs[0].detail.after.changedFields).toEqual(['baseSalary', 'effectiveFrom', 'positionAllowance', 'userId']);
    expect(auditLogs[3].detail.after.changedFields).toEqual(['bonus', 'deduction']);
  });
});

describe('W142 Pack C: HR team PATCH / DELETE / dissolve optimistic locking', () => {
  const ts = new Date('2026-12-01T00:00:00.000Z');
  const staleIso = '2026-11-30T00:00:00.000Z';

  function makeTeamLockPrisma() {
    const auditLogs: any[] = [];
    const prisma: any = {
      team: {
        findFirst: vi.fn(),
        findUnique: vi.fn(),
        updateMany: vi.fn(),
      },
      teamDataGrant: {
        updateMany: vi.fn().mockResolvedValue({ count: 1 }),
      },
      auditLog: {
        create: vi.fn(async ({ data }: any) => { auditLogs.push(data); return data; }),
      },
    };
    prisma.$transaction = vi.fn(async (fn: any) => fn(prisma));
    return { prisma, auditLogs };
  }

  it('PATCH /hr/teams/:id validates expectedUpdatedAt, checks 403 before 409, matches CAS updateMany, and distinguishes 409 conflicts vs 404', async () => {
    const { prisma, auditLogs } = makeTeamLockPrisma();
    const app = makeApp(prisma);
    const owner = ownerToken(TEST_COMPANY_ID);
    const finance = financeToken(TEST_COMPANY_ID);

    // Unauthorized (lacks hr:write) gets 403 before any version probe or 400
    const unauth = await request(app).patch('/hr/teams/t1').set('Authorization', `Bearer ${finance}`).send({ name: 'X', expectedUpdatedAt: staleIso });
    expect(unauth.status).toBe(403);
    expect(prisma.team.findFirst).not.toHaveBeenCalled();

    // Invalid types / calendar rollover -> 400 INVALID_INPUT
    for (const bad of [null, '', 123, {}, [], 'invalid', '2026-02-31T00:00:00.000Z', '2026-12-01T00:00:00']) {
      const res = await request(app).patch('/hr/teams/t1').set('Authorization', `Bearer ${owner}`).send({ name: 'New', expectedUpdatedAt: bad });
      expect(res.status).toBe(400);
      expect(res.body.error).toBe('INVALID_INPUT');
    }

    // Stale pre-check -> 409 TEAM_VERSION_CONFLICT, no writes or audit
    prisma.team.findFirst.mockResolvedValueOnce({ id: 't1', status: 'active', deletedAt: null, updatedAt: ts });
    const stale = await request(app).patch('/hr/teams/t1').set('Authorization', `Bearer ${owner}`).send({ name: 'New', expectedUpdatedAt: staleIso });
    expect(stale.status).toBe(409);
    expect(stale.body.error).toBe('TEAM_VERSION_CONFLICT');
    expect(prisma.team.updateMany).not.toHaveBeenCalled();
    expect(auditLogs).toHaveLength(0);

    // Matching version -> 200, CAS includes updatedAt and advances updatedAt
    prisma.team.findFirst
      .mockResolvedValueOnce({ id: 't1', status: 'active', deletedAt: null, updatedAt: ts })
      .mockResolvedValueOnce({ id: 't1', name: 'Renamed', status: 'active', leaderId: null, updatedAt: new Date(ts.getTime() + 1) });
    prisma.team.updateMany.mockResolvedValueOnce({ count: 1 });
    const okRes = await request(app).patch('/hr/teams/t1').set('Authorization', `Bearer ${owner}`).send({ name: 'Renamed', expectedUpdatedAt: ts.toISOString() });
    expect(okRes.status).toBe(200);
    expect(prisma.team.updateMany).toHaveBeenLastCalledWith({
      where: expect.objectContaining({ id: 't1', deletedAt: null, status: { not: 'dissolved' }, updatedAt: ts }),
      data: expect.objectContaining({ name: 'Renamed', updatedAt: expect.any(Date) }),
    });
    expect(prisma.team.updateMany.mock.calls.at(-1)![0].data.updatedAt.getTime()).toBeGreaterThan(ts.getTime());

    // TOCTOU edit race (count=0, still active) -> 409 TEAM_VERSION_CONFLICT, no audit
    auditLogs.length = 0;
    prisma.team.findFirst
      .mockResolvedValueOnce({ id: 't1', status: 'active', deletedAt: null, updatedAt: ts })
      .mockResolvedValueOnce({ id: 't1', status: 'active', deletedAt: null });
    prisma.team.updateMany.mockResolvedValueOnce({ count: 0 });
    const raceConflict = await request(app).patch('/hr/teams/t1').set('Authorization', `Bearer ${owner}`).send({ name: 'Race', expectedUpdatedAt: ts.toISOString() });
    expect(raceConflict.status).toBe(409);
    expect(raceConflict.body.error).toBe('TEAM_VERSION_CONFLICT');
    expect(auditLogs).toHaveLength(0);

    // TOCTOU dissolve race -> 409 TEAM_DISSOLVED
    prisma.team.findFirst
      .mockResolvedValueOnce({ id: 't1', status: 'active', deletedAt: null, updatedAt: ts })
      .mockResolvedValueOnce({ id: 't1', status: 'dissolved', deletedAt: BigInt(1) });
    prisma.team.updateMany.mockResolvedValueOnce({ count: 0 });
    const raceDissolved = await request(app).patch('/hr/teams/t1').set('Authorization', `Bearer ${owner}`).send({ name: 'Race', expectedUpdatedAt: ts.toISOString() });
    expect(raceDissolved.status).toBe(409);
    expect(raceDissolved.body.error).toBe('TEAM_DISSOLVED');

    // TOCTOU vanish -> 404 TEAM_NOT_FOUND
    prisma.team.findFirst
      .mockResolvedValueOnce({ id: 't1', status: 'active', deletedAt: null, updatedAt: ts })
      .mockResolvedValueOnce(null);
    prisma.team.updateMany.mockResolvedValueOnce({ count: 0 });
    const raceMissing = await request(app).patch('/hr/teams/t1').set('Authorization', `Bearer ${owner}`).send({ name: 'Race', expectedUpdatedAt: ts.toISOString() });
    expect(raceMissing.status).toBe(404);
    expect(raceMissing.body.error).toBe('TEAM_NOT_FOUND');
  });

  it('DELETE /hr/teams/:id and POST /hr/teams/:id/dissolve support body/query expectedUpdatedAt, reject duplicates/invalid, and return 409 TEAM_VERSION_CONFLICT', async () => {
    const { prisma, auditLogs } = makeTeamLockPrisma();
    const app = makeApp(prisma);
    const owner = ownerToken(TEST_COMPANY_ID);
    const hrOnly = hrSalaryToken(TEST_COMPANY_ID);

    // 403 manager check runs before 400/409 oracle
    const nonManager = await request(app)
      .delete(`/hr/teams/t1?expectedUpdatedAt=${encodeURIComponent(staleIso)}`)
      .set('Authorization', `Bearer ${hrOnly}`);
    expect(nonManager.status).toBe(403);
    expect(prisma.team.findFirst).not.toHaveBeenCalled();

    // Duplicate body + query rejected with 400 INVALID_INPUT
    const dupDelete = await request(app)
      .delete(`/hr/teams/t1?expectedUpdatedAt=${encodeURIComponent(ts.toISOString())}`)
      .set('Authorization', `Bearer ${owner}`)
      .send({ expectedUpdatedAt: ts.toISOString() });
    expect(dupDelete.status).toBe(400);
    expect(dupDelete.body.error).toBe('INVALID_INPUT');

    const dupPost = await request(app)
      .post(`/hr/teams/t1/dissolve?expectedUpdatedAt=${encodeURIComponent(ts.toISOString())}`)
      .set('Authorization', `Bearer ${owner}`)
      .send({ expectedUpdatedAt: ts.toISOString() });
    expect(dupPost.status).toBe(400);
    expect(dupPost.body.error).toBe('INVALID_INPUT');

    // Duplicate query keys -> 400 INVALID_INPUT
    const dupQuery = await request(app)
      .delete(`/hr/teams/t1?expectedUpdatedAt=${encodeURIComponent(ts.toISOString())}&expectedUpdatedAt=${encodeURIComponent(staleIso)}`)
      .set('Authorization', `Bearer ${owner}`);
    expect(dupQuery.status).toBe(400);
    expect(dupQuery.body.error).toBe('INVALID_INPUT');

    // Stale DELETE via query -> 409 TEAM_VERSION_CONFLICT, no revoke/audit
    prisma.team.findFirst.mockResolvedValueOnce({ id: 't1', deletedAt: null, updatedAt: ts });
    const staleDel = await request(app)
      .delete(`/hr/teams/t1?expectedUpdatedAt=${encodeURIComponent(staleIso)}`)
      .set('Authorization', `Bearer ${owner}`);
    expect(staleDel.status).toBe(409);
    expect(staleDel.body.error).toBe('TEAM_VERSION_CONFLICT');
    expect(prisma.teamDataGrant.updateMany).not.toHaveBeenCalled();
    expect(auditLogs).toHaveLength(0);

    // Matching DELETE via query -> 200 and passes updatedAt to CAS
    prisma.team.findFirst.mockResolvedValueOnce({ id: 't1', deletedAt: null, updatedAt: ts });
    prisma.team.updateMany.mockResolvedValueOnce({ count: 1 });
    const okDel = await request(app)
      .delete(`/hr/teams/t1?expectedUpdatedAt=${encodeURIComponent(ts.toISOString())}`)
      .set('Authorization', `Bearer ${owner}`);
    expect(okDel.status).toBe(200);
    expect(prisma.team.updateMany).toHaveBeenLastCalledWith(expect.objectContaining({
      where: expect.objectContaining({ id: 't1', deletedAt: null, updatedAt: ts }),
    }));

    // Stale POST /dissolve via JSON body -> 409 TEAM_VERSION_CONFLICT
    prisma.team.findFirst.mockResolvedValueOnce({ id: 't1', deletedAt: null, updatedAt: ts });
    const stalePost = await request(app)
      .post('/hr/teams/t1/dissolve')
      .set('Authorization', `Bearer ${owner}`)
      .send({ expectedUpdatedAt: staleIso });
    expect(stalePost.status).toBe(409);
    expect(stalePost.body.error).toBe('TEAM_VERSION_CONFLICT');
  });

  it('PATCH /hr/teams/:id advances updatedAt even when expectedUpdatedAt is omitted (legacy vs locked same-ms write)', async () => {
    const { prisma } = makeTeamLockPrisma();
    const app = makeApp(prisma);
    const owner = ownerToken(TEST_COMPANY_ID);
    const nowSpy = vi.spyOn(Date, 'now').mockReturnValue(ts.getTime());
    try {
      prisma.team.findFirst
        .mockResolvedValueOnce({ id: 't1', status: 'active', deletedAt: null, updatedAt: ts })
        .mockResolvedValueOnce({ id: 't1', name: 'Legacy', status: 'active', leaderId: null, updatedAt: new Date(ts.getTime() + 1) });
      prisma.team.updateMany.mockResolvedValueOnce({ count: 1 });
      const res = await request(app).patch('/hr/teams/t1').set('Authorization', `Bearer ${owner}`).send({ name: 'Legacy' });
      expect(res.status).toBe(200);
      const callArgs = prisma.team.updateMany.mock.calls.at(-1)![0];
      expect(callArgs.where.updatedAt).toBeUndefined();
      expect(callArgs.data.updatedAt.getTime()).toBeGreaterThan(ts.getTime());
    } finally {
      nowSpy.mockRestore();
    }
  });

  it('POST /hr/departments/:id/retire rejects unauthorized caller with 403 before touching the database (requireAuth: true)', async () => {
    const prisma: any = {
      $transaction: vi.fn(),
      department: { findUnique: vi.fn(), updateMany: vi.fn() },
    };
    const app = makeApp(prisma, { requireAuth: true });
    const res = await request(app)
      .post('/hr/departments/dept-a/retire')
      .set('Authorization', `Bearer ${financeToken(TEST_COMPANY_ID)}`)
      .send({ expectedUpdatedAt: staleIso });
    expect(res.status).toBe(403);
    expect(prisma.$transaction).not.toHaveBeenCalled();
    expect(prisma.department.findUnique).not.toHaveBeenCalled();
    expect(prisma.department.updateMany).not.toHaveBeenCalled();
  });

  it('W162 P1-5: POST /hr/teams validates name/description types, blank, and 100-char limit consistently with PATCH', async () => {
    const prisma: any = {
      department: {
        findUnique: vi.fn().mockResolvedValue({ id: 'd1', parentId: 'root', status: 'active' }),
        findFirst: vi.fn().mockResolvedValue({ id: 'd1', parentId: 'root', status: 'active' }),
      },
      team: { create: vi.fn(async ({ data }: any) => ({ ...data, status: 'active' })) },
      auditLog: { create: vi.fn(async ({ data }: any) => data) },
    };
    const app = makeApp(prisma);
    const owner = ownerToken(TEST_COMPANY_ID);

    for (const badName of [undefined, null, '', '   ', 123, { a: 1 }, ['x'], 'a'.repeat(101)]) {
      const res = await request(app)
        .post('/hr/teams')
        .set('Authorization', `Bearer ${owner}`)
        .send({ name: badName, departmentId: 'd1' });
      expect(res.status, `name=${JSON.stringify(badName)}`).toBe(400);
      expect(res.body.error).toBe('VALIDATION_FAILED');
    }
    for (const badDesc of [123, true, { x: 1 }, ['x'], 'a'.repeat(201)]) {
      const res = await request(app)
        .post('/hr/teams')
        .set('Authorization', `Bearer ${owner}`)
        .send({ name: 'Valid Team', description: badDesc, departmentId: 'd1' });
      expect(res.status, `description=${JSON.stringify(badDesc)}`).toBe(400);
      expect(res.body.error).toBe('VALIDATION_FAILED');
    }
    expect(prisma.team.create).not.toHaveBeenCalled();

    const okRes = await request(app)
      .post('/hr/teams')
      .set('Authorization', `Bearer ${owner}`)
      .send({ name: '  Valid Team  ', description: 'a'.repeat(200), departmentId: 'd1' });
    expect(okRes.status).toBe(200);
    expect(prisma.team.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ name: 'Valid Team', description: 'a'.repeat(200), departmentId: 'd1' }),
    }));
  });

  it('W162 P2-5: DELETE /hr/teams/:id emits only team_dissolve audit (with Team target & companyId) and fails closed on audit error', async () => {
    const { prisma, auditLogs } = makeTeamLockPrisma();
    const app = makeApp(prisma);
    const owner = ownerToken(TEST_COMPANY_ID);
    prisma.team.findFirst.mockResolvedValueOnce({ id: 't1', deletedAt: null, updatedAt: ts });
    prisma.team.updateMany.mockResolvedValueOnce({ count: 1 });

    const res = await request(app)
      .delete('/hr/teams/t1')
      .set('Authorization', `Bearer ${owner}`);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ ok: true, deleted: true, dissolved: true });
    expect(auditLogs).toHaveLength(1);
    expect(auditLogs[0]).toMatchObject({
      action: 'team_dissolve',
      targetType: 'Team',
      targetId: 't1',
      companyId: TEST_COMPANY_ID,
    });
    expect(prisma.team.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ deletedAt: expect.any(BigInt), status: 'dissolved' }),
    }));

    // Fail-closed: audit failure inside $transaction propagates as 500 rather than silent 200
    prisma.team.findFirst.mockResolvedValueOnce({ id: 't1', deletedAt: null, updatedAt: ts });
    prisma.team.updateMany.mockResolvedValueOnce({ count: 1 });
    prisma.auditLog.create.mockRejectedValueOnce(new Error('AUDIT_TX_FAILURE'));
    const failRes = await request(app)
      .delete('/hr/teams/t1')
      .set('Authorization', `Bearer ${owner}`);
    expect(failRes.status).toBe(500);
    expect(failRes.body.ok).toBe(false);
    expect(failRes.body.error).toBe('INTERNAL_ERROR');
  });

  it('W164 P2-1: normalizes blank/padded team descriptions in POST/PATCH and filters active teams in GET /hr/teams/:id/overview', async () => {
    const updatedAt = new Date('2026-12-20T00:00:00.000Z');
    const prisma: any = {
      department: {
        findUnique: vi.fn().mockResolvedValue({ id: 'd1', parentId: 'root', status: 'active' }),
        findFirst: vi.fn().mockResolvedValue({ id: 'd1', parentId: 'root', status: 'active' }),
      },
      team: {
        create: vi.fn(async ({ data }: any) => ({ ...data, status: 'active', updatedAt })),
        findFirst: vi.fn().mockResolvedValue({ id: 't1', name: 'Team 1', description: null, status: 'active', deletedAt: null, updatedAt }),
        updateMany: vi.fn().mockResolvedValue({ count: 1 }),
      },
      auditLog: { create: vi.fn(async ({ data }: any) => data) },
    };
    const app = makeApp(prisma);
    const owner = ownerToken(TEST_COMPANY_ID);

    // POST normalizes whitespace-only description to null and trims surrounding whitespace.
    for (const rawDesc of ['', '   \t\n ', null]) {
      const res = await request(app)
        .post('/hr/teams')
        .set('Authorization', `Bearer ${owner}`)
        .send({ name: 'Team Blank', description: rawDesc, departmentId: 'd1' });
      expect(res.status).toBe(200);
      expect(prisma.team.create).toHaveBeenLastCalledWith(expect.objectContaining({
        data: expect.objectContaining({ name: 'Team Blank', description: null }),
      }));
    }
    const postTrimRes = await request(app)
      .post('/hr/teams')
      .set('Authorization', `Bearer ${owner}`)
      .send({ name: 'Team Trim', description: '  小组说明  ', departmentId: 'd1' });
    expect(postTrimRes.status).toBe(200);
    expect(prisma.team.create).toHaveBeenLastCalledWith(expect.objectContaining({
      data: expect.objectContaining({ name: 'Team Trim', description: '小组说明' }),
    }));

    // PATCH normalizes whitespace-only description to null, trims surrounding whitespace, and omits when undefined.
    const patchBlank = await request(app)
      .patch('/hr/teams/t1')
      .set('Authorization', `Bearer ${owner}`)
      .send({ description: '   ' });
    expect(patchBlank.status).toBe(200);
    expect(prisma.team.updateMany).toHaveBeenLastCalledWith(expect.objectContaining({
      data: expect.objectContaining({ description: null }),
    }));

    const patchNull = await request(app)
      .patch('/hr/teams/t1')
      .set('Authorization', `Bearer ${owner}`)
      .send({ description: null });
    expect(patchNull.status).toBe(200);
    expect(prisma.team.updateMany).toHaveBeenLastCalledWith(expect.objectContaining({
      data: expect.objectContaining({ description: null }),
    }));

    const patchTrim = await request(app)
      .patch('/hr/teams/t1')
      .set('Authorization', `Bearer ${owner}`)
      .send({ description: '  新说明  ' });
    expect(patchTrim.status).toBe(200);
    expect(prisma.team.updateMany).toHaveBeenLastCalledWith(expect.objectContaining({
      data: expect.objectContaining({ description: '新说明' }),
    }));

    const patchOmit = await request(app)
      .patch('/hr/teams/t1')
      .set('Authorization', `Bearer ${owner}`)
      .send({ name: 'Renamed' });
    expect(patchOmit.status).toBe(200);
    const omitData = prisma.team.updateMany.mock.calls[prisma.team.updateMany.mock.calls.length - 1][0].data;
    expect('description' in omitData).toBe(false);

    // GET /hr/teams/:id/overview filters status: 'active' and deletedAt: null.
    prisma.team.findFirst.mockResolvedValueOnce(null);
    const overviewRes = await request(app)
      .get('/hr/teams/t-inactive/overview')
      .set('Authorization', `Bearer ${owner}`);
    expect(overviewRes.status).toBe(404);
    expect(overviewRes.body.message).toBe('小组不存在、已停用或已解散');
    expect(prisma.team.findFirst).toHaveBeenLastCalledWith(expect.objectContaining({
      where: expect.objectContaining({ id: 't-inactive', status: 'active', deletedAt: null }),
    }));
  });
});

describe('W173 HR & team grants hardening (P0-1, P1-5, P1-6, P1-7, P2-7)', () => {
  it('P0-1: GET /teams/:id/grants scopes by companyId, caps limit, blocks foreign team, and fails closed without companyId', async () => {
    const teamFindFirst = vi.fn();
    const grantFindMany = vi.fn().mockResolvedValue([{ id: 'g-1', teamId: 't-own' }]);
    const prisma: any = {
      team: { findFirst: teamFindFirst },
      teamDataGrant: { findMany: grantFindMany },
    };
    const app = makeApp(prisma);
    const owner = ownerToken(TEST_COMPANY_ID);
    const noCompanyOwner = ownerToken(null);

    const noCompanyRes = await request(app)
      .get('/hr/teams/t-own/grants')
      .set('Authorization', `Bearer ${noCompanyOwner}`);
    expect(noCompanyRes.status).toBe(403);
    expect(noCompanyRes.body.error).toBe('TENANT_ROUTE_UNAVAILABLE');
    expect(grantFindMany).not.toHaveBeenCalled();

    teamFindFirst.mockResolvedValueOnce(null);
    const foreignRes = await request(app)
      .get('/hr/teams/t-foreign/grants')
      .set('Authorization', `Bearer ${owner}`);
    expect(foreignRes.status).toBe(404);
    expect(foreignRes.body.error).toBe('TEAM_NOT_FOUND');
    expect(grantFindMany).not.toHaveBeenCalled();

    teamFindFirst.mockResolvedValueOnce({ id: 't-own' });
    const ownRes = await request(app)
      .get('/hr/teams/t-own/grants?activeOnly=true&limit=9999')
      .set('Authorization', `Bearer ${owner}`);
    expect(ownRes.status).toBe(200);
    expect(ownRes.body.grants).toEqual([{ id: 'g-1', teamId: 't-own' }]);
    expect(grantFindMany).toHaveBeenCalledWith({
      where: {
        teamId: 't-own',
        revokedAt: null,
        team: { department: { companyId: TEST_COMPANY_ID } },
        AND: [{ team: { department: { companyId: TEST_COMPANY_ID } } }],
      },
      orderBy: [{ grantedAt: 'desc' }, { id: 'desc' }],
      take: 500,
    });

    const badLimit = await request(app)
      .get('/hr/teams/t-own/grants?limit=abc')
      .set('Authorization', `Bearer ${owner}`);
    expect(badLimit.status).toBe(400);
    expect(badLimit.body.error).toBe('VALIDATION_FAILED');

    const badActiveOnly = await request(app)
      .get('/hr/teams/t-own/grants?activeOnly=true&activeOnly=false')
      .set('Authorization', `Bearer ${owner}`);
    expect(badActiveOnly.status).toBe(400);
    expect(badActiveOnly.body.error).toBe('VALIDATION_FAILED');

    for (const badVal of ['maybe', '1', 'TRUE', 'yes', 'FALSE']) {
      const res = await request(app)
        .get(`/hr/teams/t-own/grants?activeOnly=${badVal}`)
        .set('Authorization', `Bearer ${owner}`);
      expect(res.status, `activeOnly=${badVal}`).toBe(400);
      expect(res.body.error, `activeOnly=${badVal}`).toBe('VALIDATION_FAILED');
    }

    teamFindFirst.mockResolvedValueOnce({ id: 't-own' });
    const falseRes = await request(app)
      .get('/hr/teams/t-own/grants?activeOnly=false')
      .set('Authorization', `Bearer ${owner}`);
    expect(falseRes.status).toBe(200);
  });

  it('P1-5: rejects array/object/oversized query params with 400 VALIDATION_FAILED', async () => {
    const prisma: any = {
      employeeProfile: { findMany: vi.fn().mockResolvedValue([]) },
      employmentEvent: { findMany: vi.fn().mockResolvedValue([]) },
      attendanceRecord: { findMany: vi.fn().mockResolvedValue([]) },
      leaveRequest: { findMany: vi.fn().mockResolvedValue([]) },
      performanceReview: { findMany: vi.fn().mockResolvedValue([]) },
      trainingCourse: { findMany: vi.fn().mockResolvedValue([]) },
      trainingEnrollment: { findMany: vi.fn().mockResolvedValue([]) },
    };
    const app = makeApp(prisma, { requireAuth: false });
    const tooLong = 'x'.repeat(201);

    const cases = [
      `/hr/employees?q=a&q=b`,
      `/hr/employees?q=${tooLong}`,
      `/hr/employees?status[ne]=x`,
      `/hr/employment-events?userId=a&userId=b`,
      `/hr/employment-events?type=${tooLong}`,
      `/hr/attendance?month=2026-01&month=2026-02`,
      `/hr/attendance?status=${tooLong}`,
      `/hr/attendance/summary?month=2026-01&month=2026-02`,
      `/hr/attendance/summary?month=${tooLong}`,
      `/hr/leave-requests?userId=a&userId=b`,
      `/hr/leave-requests?status=${tooLong}`,
      `/hr/performance-reviews?cycleId=a&cycleId=b`,
      `/hr/performance-reviews?userId=${tooLong}`,
      `/hr/training-courses?status=a&status=b`,
      `/hr/training-courses?status=${tooLong}`,
      `/hr/training-enrollments?courseId=a&courseId=b`,
      `/hr/training-enrollments?userId=${tooLong}`,
    ];
    for (const url of cases) {
      const res = await request(app).get(url);
      expect(res.status, url).toBe(400);
      expect(res.body.error, url).toBe('VALIDATION_FAILED');
    }
    expect(prisma.employeeProfile.findMany).not.toHaveBeenCalled();
    expect(prisma.employmentEvent.findMany).not.toHaveBeenCalled();
    expect(prisma.attendanceRecord.findMany).not.toHaveBeenCalled();
    expect(prisma.leaveRequest.findMany).not.toHaveBeenCalled();
    expect(prisma.performanceReview.findMany).not.toHaveBeenCalled();
    expect(prisma.trainingCourse.findMany).not.toHaveBeenCalled();
    expect(prisma.trainingEnrollment.findMany).not.toHaveBeenCalled();
  });

  it('P1-6: POST /performance-reviews/:id/confirm forces reviewerId to authenticated actor and ignores spoofed body reviewerId', async () => {
    let capturedData: any = null;
    const prisma: any = {
      performanceReview: {
        findUnique: vi.fn()
          .mockResolvedValueOnce({ id: 'rev-1', status: 'Submitted' })
          .mockResolvedValueOnce({ id: 'rev-1', status: 'Confirmed', reviewerId: 'owner-1' }),
        updateMany: vi.fn(async ({ data }: any) => {
          capturedData = data;
          return { count: 1 };
        }),
      },
      auditLog: { create: vi.fn(async ({ data }: any) => data) },
    };
    const app = makeApp(prisma, { requireAuth: false });
    const res = await request(app)
      .post('/hr/performance-reviews/rev-1/confirm')
      .set('Authorization', `Bearer ${ownerToken()}`)
      .send({ managerScore: 90, finalScore: 92, grade: 'A', reviewerId: 'spoofed-boss' });
    // Note: with JWT attached, companyHrClient blocks non-company legacy performanceReview (403);
    // verify the spoofed reviewerId is also never written when hitting the handler directly without JWT.
    expect(res.status).toBe(403);
    expect(prisma.performanceReview.updateMany).not.toHaveBeenCalled();

    const noJwtRes = await request(app)
      .post('/hr/performance-reviews/rev-1/confirm')
      .send({ managerScore: 90, finalScore: 92, grade: 'A', reviewerId: 'spoofed-boss' });
    expect(noJwtRes.status).toBe(200);
    expect(capturedData.reviewerId).toBe('system');
    expect(JSON.stringify(capturedData)).not.toContain('spoofed-boss');

    // Also verify when req.actor is populated, req.actor.userId wins over req.body.reviewerId.
    prisma.performanceReview.findUnique
      .mockResolvedValueOnce({ id: 'rev-1', status: 'Submitted' })
      .mockResolvedValueOnce({ id: 'rev-1', status: 'Confirmed', reviewerId: 'real-reviewer-9' });
    const actorApp = express();
    actorApp.use(express.json());
    actorApp.use((req, _res, next) => { (req as any).actor = { userId: 'real-reviewer-9' }; next(); });
    actorApp.use('/hr', createHRRouter({ prisma, requireAuth: false }));
    const actorRes = await request(actorApp)
      .post('/hr/performance-reviews/rev-1/confirm')
      .send({ managerScore: 90, finalScore: 92, grade: 'A', reviewerId: 'spoofed-boss' });
    expect(actorRes.status).toBe(200);
    expect(capturedData.reviewerId).toBe('real-reviewer-9');
  });

  it('P2-7 & P1-7: validates leaderId, caps GET /teams & GET /personnel, clears leaderId when removing leader, redacts attendance userId echo, and preserves OrganizationError.code on POST /departments', async () => {
    const teamUpdateMany = vi.fn().mockResolvedValue({ count: 1 });
    const teamFindMany = vi.fn().mockResolvedValue([]);
    const userFindMany = vi.fn().mockResolvedValue([]);
    const auditLogs: any[] = [];
    const prisma: any = {
      department: {
        findUnique: vi.fn().mockResolvedValue({ id: 'd1', parentId: 'root', status: 'active' }),
        findFirst: vi.fn().mockResolvedValue({ id: 'd1', parentId: 'root', status: 'active' }),
        findMany: vi.fn().mockResolvedValue([]),
      },
      role: { findMany: vi.fn().mockResolvedValue([]) },
      jobPosition: { findMany: vi.fn().mockResolvedValue([]) },
      team: {
        findMany: teamFindMany,
        findFirst: vi.fn().mockResolvedValue({ id: 't1', leaderId: 'u-leader', status: 'active', deletedAt: null, updatedAt: new Date('2026-12-01T00:00:00Z') }),
        create: vi.fn(),
        updateMany: teamUpdateMany,
      },
      teamMember: { updateMany: vi.fn().mockResolvedValue({ count: 1 }) },
      userAccount: {
        findMany: userFindMany,
        findUnique: vi.fn().mockResolvedValue(null),
      },
      auditLog: { create: vi.fn(async ({ data }: any) => { auditLogs.push(data); return data; }) },
      $transaction: vi.fn(async (fn: any) => fn(prisma)),
    };
    const app = makeApp(prisma);
    const owner = ownerToken(TEST_COMPANY_ID);

    // Invalid leaderId types on POST /teams and PATCH /teams/:id
    for (const badLeader of [123, {}, [], true, 'l'.repeat(201)]) {
      const postRes = await request(app)
        .post('/hr/teams')
        .set('Authorization', `Bearer ${owner}`)
        .send({ name: 'Team A', departmentId: 'd1', leaderId: badLeader });
      expect(postRes.status).toBe(400);
      expect(postRes.body.error).toBe('VALIDATION_FAILED');

      const patchRes = await request(app)
        .patch('/hr/teams/t1')
        .set('Authorization', `Bearer ${owner}`)
        .send({ leaderId: badLeader });
      expect(patchRes.status).toBe(400);
      expect(patchRes.body.error).toBe('VALIDATION_FAILED');
    }
    expect(prisma.team.create).not.toHaveBeenCalled();

    // P1-7: GET /teams and GET /personnel pass take: 500
    await request(app).get('/hr/teams').set('Authorization', `Bearer ${owner}`).expect(200);
    expect(teamFindMany).toHaveBeenCalledWith(expect.objectContaining({ take: 500 }));
    await request(app).get('/hr/personnel').set('Authorization', `Bearer ${owner}`).expect(200);
    expect(userFindMany).toHaveBeenCalledWith(expect.objectContaining({ take: 500 }));

    // Removing the current leader clears team.leaderId to null inside $transaction and audits leaderCleared: true
    prisma.$transaction.mockClear();
    const removeLeader = await request(app)
      .delete('/hr/teams/t1/members/u-leader')
      .set('Authorization', `Bearer ${owner}`);
    expect(removeLeader.status).toBe(200);
    expect(removeLeader.body).toEqual({ ok: true, removed: true });
    expect(prisma.$transaction).toHaveBeenCalledTimes(1);
    expect(teamUpdateMany).toHaveBeenCalledWith({
      where: expect.objectContaining({ id: 't1', leaderId: 'u-leader', deletedAt: null, status: { not: 'dissolved' } }),
      data: { leaderId: null },
    });
    expect(auditLogs.at(-1).detail.after.leaderCleared).toBe(true);

    // Attendance error must not echo raw unbounded userId
    const badAttendanceUser = 'SENSITIVE_GHOST_USER_' + 'X'.repeat(300);
    const attRes = await request(makeApp(prisma, { requireAuth: false }))
      .post('/hr/attendance')
      .send({ userId: badAttendanceUser, date: '2026-12-01' });
    expect(attRes.status).toBe(400);
    expect(attRes.body.message).toContain('userId 不存在');
    expect(attRes.body.message).not.toContain('SENSITIVE_GHOST_USER_');

    // POST /departments preserves non-default OrganizationError.code
    vi.mocked(organizationService.createOrganizationDepartment).mockRejectedValueOnce(
      new organizationService.OrganizationError('部门状态冲突', 409, 'ORG_DEPT_CUSTOM_CONFLICT'),
    );
    const deptRes = await request(app)
      .post('/hr/departments')
      .set('Authorization', `Bearer ${owner}`)
      .send({ name: 'Dup' });
    expect(deptRes.status).toBe(409);
    expect(deptRes.body.error).toBe('ORG_DEPT_CUSTOM_CONFLICT');
    expect(deptRes.body.message).toBe('部门状态冲突');
  });
});
