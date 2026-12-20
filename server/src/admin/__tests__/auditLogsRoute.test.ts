import { describe, expect, it, vi, beforeEach } from 'vitest';
import express from 'express';
import request from 'supertest';
import { createAuthService } from '../../auth/service';
import { createAdminRouter } from '../route';

function adminToken() {
  return createAuthService().signToken({
    userId: 'owner-1',
    displayName: 'Owner',
    roles: ['owner'],
    permissions: ['users:read', 'users:write', 'users:delete', 'roles:read', 'roles:write'],
    departmentIds: [],
  });
}

function makeApp(opts: { logs?: any[]; count?: number } = {}) {
  const logs = opts.logs ?? [];
  const count = opts.count ?? logs.length;
  const findMany = vi.fn().mockResolvedValue(logs);
  const countFn = vi.fn().mockResolvedValue(count);
  const prisma = { auditLog: { findMany, count: countFn } } as any;
  const app = express();
  app.use(express.json());
  app.use('/admin', createAdminRouter({ prisma }));
  return { app, findMany, countFn, token: adminToken() };
}

describe('task ERP-P1 audit-query: GET /audit-logs filters', () => {
  beforeEach(() => { vi.clearAllMocks(); });

  it('targetType + targetId 过滤进入 where', async () => {
    const { app, findMany, countFn, token } = makeApp({ logs: [{ id: 'a1' }], count: 1 });
    const res = await request(app).get('/admin/audit-logs?targetType=Order&targetId=ORD__1').set('Authorization', `Bearer ${token}`);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ ok: true, logs: [{ id: 'a1' }], total: 1 });
    expect(findMany.mock.calls[0][0].where).toMatchObject({ targetType: 'Order', targetId: 'ORD__1' });
    expect(countFn.mock.calls[0][0].where).toMatchObject({ targetType: 'Order', targetId: 'ORD__1' });
  });

  it('time range (createdFrom/createdTo) 进入 where.createdAt', async () => {
    const { app, findMany, token } = makeApp();
    await request(app).get('/admin/audit-logs?createdFrom=1000&createdTo=2000').set('Authorization', `Bearer ${token}`);
    const where = findMany.mock.calls[0][0].where;
    expect(where.createdAt).toBeTruthy();
    expect(where.createdAt.gte).toBeInstanceOf(Date);
    expect(where.createdAt.lte).toBeInstanceOf(Date);
    expect(where.createdAt.gte.getTime()).toBe(1000);
    expect(where.createdAt.lte.getTime()).toBe(2000);
  });

  it('combined filters 同 where', async () => {
    const { app, findMany, countFn, token } = makeApp();
    await request(app).get('/admin/audit-logs?action=delete_order&actorId=u1&targetType=Order&targetId=ORD__1&createdFrom=1000').set('Authorization', `Bearer ${token}`);
    const expectedWhere = { action: 'delete_order', actorId: 'u1', targetType: 'Order', targetId: 'ORD__1', createdAt: { gte: new Date(1000) } };
    expect(findMany.mock.calls[0][0].where).toMatchObject(expectedWhere);
    expect(countFn.mock.calls[0][0].where).toMatchObject(expectedWhere);
  });

  it('count 使用同一 where', async () => {
    const { app, findMany, countFn, token } = makeApp();
    await request(app).get('/admin/audit-logs?targetType=Invoice').set('Authorization', `Bearer ${token}`);
    const findWhere = findMany.mock.calls[0][0].where;
    const countWhere = countFn.mock.calls[0][0].where;
    expect(JSON.stringify(countWhere)).toEqual(JSON.stringify(findWhere));
  });

  it('limit cap 500', async () => {
    const { app, findMany, token } = makeApp();
    await request(app).get('/admin/audit-logs?limit=1000').set('Authorization', `Bearer ${token}`);
    expect(findMany.mock.calls[0][0].take).toBe(500);
  });

  it('invalid pagination limit=-1 → 400', async () => {
    const { app, findMany, token } = makeApp();
    const res = await request(app).get('/admin/audit-logs?limit=-1').set('Authorization', `Bearer ${token}`);
    expect(res.status).toBe(400);
    expect(res.body.error).toBe('INVALID_PAGINATION');
    expect(findMany).not.toHaveBeenCalled();
  });

  it('invalid pagination offset=abc → 400', async () => {
    const { app, token } = makeApp();
    const res = await request(app).get('/admin/audit-logs?offset=abc').set('Authorization', `Bearer ${token}`);
    expect(res.status).toBe(400);
    expect(res.body.error).toBe('INVALID_PAGINATION');
  });

  it('invalid date createdFrom=xyz → 400', async () => {
    const { app, findMany, token } = makeApp();
    const res = await request(app).get('/admin/audit-logs?createdFrom=xyz').set('Authorization', `Bearer ${token}`);
    expect(res.status).toBe(400);
    expect(res.body.error).toBe('INVALID_DATE_RANGE');
    expect(findMany).not.toHaveBeenCalled();
  });

  it('from > to → 400', async () => {
    const { app, findMany, token } = makeApp();
    const res = await request(app).get('/admin/audit-logs?createdFrom=2000&createdTo=1000').set('Authorization', `Bearer ${token}`);
    expect(res.status).toBe(400);
    expect(res.body.error).toBe('INVALID_DATE_RANGE');
    expect(findMany).not.toHaveBeenCalled();
  });

  it('无 filter → payload {ok,logs,total} 不破坏', async () => {
    const { app, token } = makeApp({ logs: [{ id: 'a1' }, { id: 'a2' }], count: 2 });
    const res = await request(app).get('/admin/audit-logs').set('Authorization', `Bearer ${token}`);
    expect(res.status).toBe(200);
    expect(res.body.ok).toBe(true);
    expect(res.body.logs).toHaveLength(2);
    expect(res.body.total).toBe(2);
  });

  it('orderBy createdAt desc, id desc 稳定分页排序', async () => {
    const { app, findMany, token } = makeApp();
    await request(app).get('/admin/audit-logs').set('Authorization', `Bearer ${token}`);
    expect(findMany.mock.calls[0][0].orderBy).toEqual([{ createdAt: 'desc' }, { id: 'desc' }]);
  });
});

describe('W101 · 审计查询/导出对薪酬明细的 sensitive:salary 脱敏门禁', () => {
  const tokenWith = (permissions: string[], roles: string[] = []) => createAuthService().signToken({
    userId: 'u-audit',
    displayName: 'AuditAdmin',
    roles,
    permissions,
    departmentIds: [],
    authorizationLoaded: true,
  } as any);

  const sampleLogs = () => [
    {
      id: 'sal-log-1',
      actorId: 'hr-1',
      actor: { id: 'hr-1', displayName: 'HR专员', email: 'hr@example.test' },
      action: 'set_salary_structure',
      targetType: 'SalaryStructure',
      targetId: 'emp-1',
      createdAt: new Date('2026-10-18T02:00:00Z'),
      beforeValue: { baseSalary: 19000 },
      afterValue: { baseSalary: 25000 },
      detail: { source: 'route:hr:set_salary_structure', note: '调薪SECRET_999', after: { baseSalary: 25000, positionAllowance: 4500 } },
    },
    {
      id: 'pay-log-2',
      actorId: 'hr-1',
      actor: { id: 'hr-1', displayName: 'HR专员', email: 'hr@example.test' },
      action: 'update_payroll_item',
      targetType: 'payroll-items',
      targetId: 'item-1',
      createdAt: new Date('2026-10-18T02:05:00Z'),
      detail: { source: 'route:hr:update_payroll_item', after: { bonus: 8888, net: 33888 } },
    },
    {
      id: 'ord-log-3',
      actorId: 'sales-1',
      actor: { id: 'sales-1', displayName: '业务员', email: 's@example.test' },
      action: 'update_order',
      targetType: 'Order',
      targetId: 'ORD-100',
      createdAt: new Date('2026-10-18T02:10:00Z'),
      detail: { source: 'route:orders:update', after: { status: 'Confirmed', total: 12345 } },
    },
  ];

  function makeSalaryAuditApp() {
    const logs = sampleLogs();
    const prisma: any = {
      auditLog: {
        findMany: vi.fn().mockResolvedValue(logs),
        count: vi.fn().mockResolvedValue(logs.length),
        create: vi.fn().mockResolvedValue({}),
      },
    };
    const app = express();
    app.use(express.json());
    app.use('/admin', createAdminRouter({ prisma }));
    return app;
  }

  it('仅持 users:admin（无 sensitive:salary）查列表：薪酬明细与前后值被脱敏，非薪酬审计原样保留', async () => {
    const app = makeSalaryAuditApp();
    const res = await request(app)
      .get('/admin/audit-logs')
      .set('Authorization', `Bearer ${tokenWith(['users:admin'])}`);
    expect(res.status).toBe(200);
    expect(res.body.logs).toHaveLength(3);

    const sal = res.body.logs[0];
    expect(sal).toMatchObject({ id: 'sal-log-1', actorId: 'hr-1', action: 'set_salary_structure', targetType: 'SalaryStructure', targetId: 'emp-1', beforeValue: '[REDACTED]', afterValue: '[REDACTED]' });
    expect(sal.detail).toEqual({ source: 'route:hr:set_salary_structure', redacted: true, redactionReason: 'SENSITIVE_SALARY' });

    const pay = res.body.logs[1];
    expect(pay.detail).toEqual({ source: 'route:hr:update_payroll_item', redacted: true, redactionReason: 'SENSITIVE_SALARY' });

    const raw = JSON.stringify(res.body.logs);
    for (const secret of ['19000', '25000', '4500', '8888', '33888', 'SECRET_999']) {
      expect(raw).not.toContain(secret);
    }
    expect(res.body.logs[2].detail).toEqual({ source: 'route:orders:update', after: { status: 'Confirmed', total: 12345 } });
  });

  it('持 users:admin + audit:export（无 sensitive:salary）导出 CSV：不含明文薪资，保留审计行与非薪酬明细', async () => {
    const app = makeSalaryAuditApp();
    const res = await request(app)
      .get('/admin/audit-logs/export')
      .set('Authorization', `Bearer ${tokenWith(['users:admin', 'audit:export'])}`);
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toContain('text/csv');
    for (const secret of ['19000', '25000', '4500', '8888', '33888', 'SECRET_999']) {
      expect(res.text).not.toContain(secret);
    }
    expect(res.text).toContain('HR专员');
    expect(res.text).toContain('set_salary_structure');
    expect(res.text).toContain('SENSITIVE_SALARY');
    expect(res.text).toContain('[REDACTED]');
    expect(res.text).toContain('12345');
  });

  it('持 users:admin + sensitive:salary（及 audit:export）或 owner 可正常读取薪酬审计明细', async () => {
    const app = makeSalaryAuditApp();
    const listRes = await request(app)
      .get('/admin/audit-logs')
      .set('Authorization', `Bearer ${tokenWith(['users:admin', 'sensitive:salary'])}`);
    expect(listRes.status).toBe(200);
    expect(listRes.body.logs[0].detail.after.baseSalary).toBe(25000);
    expect(listRes.body.logs[1].detail.after.bonus).toBe(8888);

    const exportRes = await request(app)
      .get('/admin/audit-logs/export')
      .set('Authorization', `Bearer ${tokenWith(['users:admin', 'audit:export', 'sensitive:salary'])}`);
    expect(exportRes.status).toBe(200);
    expect(exportRes.text).toContain('25000');
    expect(exportRes.text).toContain('8888');

    const ownerRes = await request(app)
      .get('/admin/audit-logs')
      .set('Authorization', `Bearer ${tokenWith(['users:admin'], ['owner'])}`);
    expect(ownerRes.status).toBe(200);
    expect(ownerRes.body.logs[0].detail.after.baseSalary).toBe(25000);
  });

  it('owner 携带不含 sensitive:salary 的 permissionCeiling 仍强制脱敏（列表与导出）', async () => {
    const app = makeSalaryAuditApp();
    const ceilingToken = createAuthService().signToken({
      userId: 'owner-limited',
      displayName: 'LimitedOwner',
      roles: ['owner'],
      permissions: ['users:admin', 'audit:export'],
      permissionCeiling: ['users:admin', 'audit:export'],
      departmentIds: [],
      authorizationLoaded: true,
    } as any);

    const listRes = await request(app)
      .get('/admin/audit-logs')
      .set('Authorization', `Bearer ${ceilingToken}`);
    expect(listRes.status).toBe(200);
    const listText = JSON.stringify(listRes.body.logs);
    for (const secret of ['19000', '25000', '4500', '8888', '33888', 'SECRET_999']) {
      expect(listText).not.toContain(secret);
    }
    expect(listRes.body.logs[0].detail).toMatchObject({ redacted: true, redactionReason: 'SENSITIVE_SALARY' });
    expect(listRes.body.logs[2].detail).toEqual({ source: 'route:orders:update', after: { status: 'Confirmed', total: 12345 } });

    const exportRes = await request(app)
      .get('/admin/audit-logs/export')
      .set('Authorization', `Bearer ${ceilingToken}`);
    expect(exportRes.status).toBe(200);
    for (const secret of ['19000', '25000', '4500', '8888', '33888', 'SECRET_999']) {
      expect(exportRes.text).not.toContain(secret);
    }
    expect(exportRes.text).toContain('SENSITIVE_SALARY');
  });

  it('历史非标准命名与中文薪酬目标（action/detail.payload/detail.items/detail.baseSalary）均被剥离', async () => {
    const legacyLogs = [
      {
        id: 'legacy-1',
        actorId: 'hr-1',
        action: 'set_salary_structure',
        targetType: 'Employee',
        targetId: 'emp-9',
        createdAt: new Date('2026-10-18T03:00:00Z'),
        detail: { payload: { amount: 41000 }, items: [{ net: 41000 }], baseSalary: 38000 },
      },
      {
        id: 'legacy-2',
        actorId: 'hr-1',
        action: 'adjust',
        targetType: '薪资结构',
        targetId: 'emp-10',
        createdAt: new Date('2026-10-18T03:05:00Z'),
        detail: { payload: { net: 52000 }, items: [{ bonus: 7777 }], baseSalary: 45000 },
      },
    ];
    const prisma: any = {
      auditLog: {
        findMany: vi.fn().mockResolvedValue(legacyLogs),
        count: vi.fn().mockResolvedValue(legacyLogs.length),
        create: vi.fn().mockResolvedValue({}),
      },
    };
    const app = express();
    app.use(express.json());
    app.use('/admin', createAdminRouter({ prisma }));

    const res = await request(app)
      .get('/admin/audit-logs')
      .set('Authorization', `Bearer ${tokenWith(['users:admin'])}`);
    expect(res.status).toBe(200);
    const raw = JSON.stringify(res.body.logs);
    for (const secret of ['41000', '38000', '52000', '7777', '45000', 'payload', 'items', 'baseSalary']) {
      expect(raw).not.toContain(secret);
    }
    expect(res.body.logs[0].detail).toEqual({ redacted: true, redactionReason: 'SENSITIVE_SALARY' });
    expect(res.body.logs[1].detail).toEqual({ redacted: true, redactionReason: 'SENSITIVE_SALARY' });
  });
});
