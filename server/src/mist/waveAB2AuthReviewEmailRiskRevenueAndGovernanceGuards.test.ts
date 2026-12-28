import { describe, expect, it, vi } from 'vitest';
import express from 'express';
import request from 'supertest';
import { createAuthService } from '../auth/service';
import { createAuthRouter } from '../auth/route';
import { createCompanyEmploymentService } from '../hr/companyEmploymentService';
import { saveCompanyAccountAssignment } from '../admin/companyAccountAssignment';
import { createMistRouter } from './route';
import { MistRepository } from './repository';
import { readableCommand } from './agentAuditRead';
import { applyMistCommand, createMistState, mistCommandPermission, type MistContext, type MistState } from '../shared/mistWorkspace';
import { applyRiskCommand } from '../shared/mistRisk';
import { orderRevenueSplit } from '../shared/mistOrderCost';
import { applyOrderGovernanceCommand, cancelReviewEntity } from '../shared/mistOrderGovernance';
import { applyRfqCommand } from '../shared/mistSourcing';
import { createMistOrderRecords } from '../shared/mistOrderCreation';

const COMPANY_ID = '11111111-1111-4111-8111-111111111111';
const authSvc = createAuthService();

function makeCtx(overrides: Partial<MistContext> = {}): MistContext {
  let seq = 0;
  return {
    now: '2026-12-28T04:00:00.000Z',
    actorId: 'u-sales-1',
    actorName: '周宁',
    id: () => `ab2-${++seq}`,
    can: () => true,
    members: [
      { id: 'u-boss', name: '老板', active: true, owner: true, groups: ['garment', 'fabric'], roles: ['role-super-admin'] },
      { id: 'u-sales-1', name: '周宁', active: true, owner: false, groups: ['garment'], roles: ['role-sales'] },
      { id: 'u-sales-2', name: '陈明', active: true, owner: false, groups: ['garment'], roles: ['role-sales'] },
    ],
    authority: {
      orderMain: { garment: ['u-boss'], fabric: ['u-boss'] },
      risk: { all: false, orders: true, customers: true },
    } as any,
    ...overrides,
  };
}

function emptyState(): MistState {
  return createMistState(makeCtx(), 'empty');
}

function makeActor(permissions: string[], userId = 'u-test') {
  return {
    userId,
    username: userId,
    displayName: 'Test Actor',
    role: permissions.includes('*') ? 'owner' : 'member',
    roles: permissions.includes('*') ? ['owner'] : ['member'],
    permissions,
    companyId: COMPANY_ID,
    primaryDeptId: 'dept-1',
    departmentIds: ['dept-1'],
  } as any;
}

describe('Wave AB2 Backend Auth, HR, Review, Email Proposal, Risk, Revenue & Governance Guards (14 fixes)', () => {
  it('AB2-01 P0 & AB2-12 P2: HR Transfer revokes userPermissionOverrides and upsertProfile validates text types & length', async () => {
    const overrideUpdateMany = vi.fn(async () => ({ count: 2 }));
    const profileUpdate = vi.fn(async ({ data }: any) => ({ id: 'ep-1', userId: 'u-1', employmentStatus: 'Regular', ...data }));
    const prisma: any = {
      $transaction: async (fn: any) => fn(prisma),
      $queryRaw: vi.fn(async () => [{ id: COMPANY_ID }]),
      company: { findUnique: vi.fn(async () => ({ id: COMPANY_ID, status: 'active', settings: {} })) },
      companyMember: {
        findUnique: vi.fn(async ({ where }: any) => {
          const uid = where.companyId_userId.userId;
          const isHr = uid === 'u-hr';
          return {
            id: `cm-${uid}`, userId: uid, companyId: COMPANY_ID, status: 'active',
            user: {
              id: uid, status: 'active', deletedAt: null, primaryDeptId: 'dept-1', metadata: {},
              roles: isHr
                ? [{ roleId: 'r-hr', departmentId: 'dept-1', role: { id: 'r-hr', code: 'role-hr', name: '人事', companyId: COMPANY_ID }, department: { id: 'dept-1', companyId: COMPANY_ID } }]
                : [{ roleId: 'r-fin', departmentId: 'dept-1', role: { id: 'r-fin', code: 'role-finance', name: '财务', companyId: COMPANY_ID }, department: { id: 'dept-1', companyId: COMPANY_ID } }],
            },
          };
        }),
        count: vi.fn(async () => 2),
        update: vi.fn(async () => ({})),
      },
      userAccount: {
        findUnique: vi.fn(async ({ where }: any) => ({ id: where.id, status: 'active', deletedAt: null, primaryDeptId: 'dept-1', metadata: {} })),
        update: vi.fn(async () => ({})),
      },
      role: {
        findFirst: vi.fn(async () => ({ id: 'r-sales', code: 'role-sales', name: '业务员', companyId: COMPANY_ID })),
      },
      department: {
        findFirst: vi.fn(async () => ({ id: 'dept-1', companyId: COMPANY_ID, status: 'active', parentId: 'root' })),
        updateMany: vi.fn(async () => ({ count: 0 })),
      },
      employeeProfile: {
        findUnique: vi.fn(async () => ({ id: 'ep-1', companyId: COMPANY_ID, userId: 'u-1', hireDate: '2026-01-01', employmentStatus: 'Regular', deletedAt: null })),
        update: profileUpdate,
      },
      userRole: { deleteMany: vi.fn(async () => ({ count: 1 })), create: vi.fn(async () => ({})) },
      team: { updateMany: vi.fn(async () => ({ count: 0 })) },
      teamMember: { updateMany: vi.fn(async () => ({ count: 0 })) },
      orderApprovalAuthority: { updateMany: vi.fn(async () => ({ count: 1 })) },
      userPermissionOverrides: { updateMany: overrideUpdateMany },
      employmentEvent: {
        findFirst: vi.fn(async () => null),
        create: vi.fn(async ({ data }: any) => ({ id: 'ev-1', ...data })),
      },
      auditLog: { create: vi.fn(async () => ({})) },
    };
    const svc = createCompanyEmploymentService(prisma, COMPANY_ID, 'u-hr', { canAssignJobs: true });

    // AB2-12: non-string & overlong notes rejected with 400 VALIDATION_FAILED
    await expect(svc.upsertProfile({ userId: 'u-1', notes: { bad: true } as any })).rejects.toMatchObject({ statusCode: 400, code: 'VALIDATION_FAILED' });
    await expect(svc.upsertProfile({ userId: 'u-1', notes: 'x'.repeat(2001) })).rejects.toMatchObject({ statusCode: 400, code: 'VALIDATION_FAILED' });

    // AB2-01: Transfer with position change MUST revoke active userPermissionOverrides
    await svc.recordEmploymentEvent('u-hr', {
      userId: 'u-1', type: 'Transfer', effectiveDate: '2026-12-28', toPositionId: 'r-sales', toDeptId: 'dept-1', reason: '内部转岗',
    });
    expect(overrideUpdateMany).toHaveBeenCalledWith({
      where: { companyId: COMPANY_ID, userId: 'u-1', isActive: true },
      data: { isActive: false },
    });
  });

  it('AB2-02 P1: admin demotion in same department also demotes teamMember.role from leader to member', async () => {
    const teamMemberUpdateMany = vi.fn(async () => ({ count: 1 }));
    const prisma: any = {
      $transaction: async (fn: any) => fn(prisma),
      $queryRaw: vi.fn(async () => [{ id: COMPANY_ID }]),
      company: { findUnique: vi.fn(async () => ({ id: COMPANY_ID, status: 'active', settings: {} })) },
      companyMember: {
        findUnique: vi.fn(async ({ where }: any) => {
          const uid = where.companyId_userId.userId;
          return { id: `cm-${uid}`, userId: uid, companyId: COMPANY_ID, status: 'active', user: { status: 'active', deletedAt: null } };
        }),
        count: vi.fn(async () => 2),
        update: vi.fn(async () => ({})),
      },
      userAccount: {
        findUnique: vi.fn(async ({ where }: any) => ({
          id: where.id, displayName: 'Target', email: 't@example.com', status: 'active', deletedAt: null, primaryDeptId: 'dept-1', metadata: {},
        })),
        findFirst: vi.fn(async () => null),
        update: vi.fn(async () => ({})),
      },
      employeeProfile: { findFirst: vi.fn(async () => null) },
      department: {
        findFirst: vi.fn(async () => ({ id: 'dept-1', companyId: COMPANY_ID, status: 'active', parentId: 'root' })),
        updateMany: vi.fn(async () => ({ count: 0 })),
      },
      role: {
        findMany: vi.fn(async () => [{ id: 'r-sales', code: 'role-sales', name: '业务员', companyId: COMPANY_ID }]),
      },
      userRole: {
        findFirst: vi.fn(async () => ({ id: 'ur-owner' })),
        findMany: vi.fn(async () => [{ roleId: 'role-sales-manager', departmentId: 'dept-1' }]),
        deleteMany: vi.fn(async () => ({ count: 1 })),
        create: vi.fn(async () => ({})),
      },
      team: { updateMany: vi.fn(async () => ({ count: 1 })) },
      teamMember: { updateMany: teamMemberUpdateMany },
      orderApprovalAuthority: { updateMany: vi.fn(async () => ({ count: 0 })) },
      userPermissionOverrides: { updateMany: vi.fn(async () => ({ count: 0 })) },
      auditLog: { create: vi.fn(async () => ({})) },
    };

    await saveCompanyAccountAssignment(prisma, {
      companyId: COMPANY_ID,
      actorId: 'u-admin',
      actorIsOwner: true,
      userId: 'u-target',
      displayName: 'Target',
      email: 't@example.com',
      departmentId: 'dept-1',
      roles: ['r-sales'],
    });
    expect(teamMemberUpdateMany).toHaveBeenCalledWith({
      where: { userId: 'u-target', role: 'leader', leftAt: null, team: { department: { companyId: COMPANY_ID } } },
      data: { role: 'member' },
    });
  });

  it('AB2-03 P1: same-origin Referer with path (without Origin) is allowed on state-changing platform-model write while cross-origin Referer is rejected 403', async () => {
    const app = express();
    app.use(express.json());
    const token = authSvc.signToken({
      userId: 'u-plat', username: 'plat', displayName: 'Plat', role: 'platform_admin', roles: ['platform_admin'],
      permissions: ['*'], companyId: null, platformRole: 'platform_admin', platformOnly: true, primaryDeptId: null, departmentIds: [],
    } as any);
    app.use('/api/mist', createMistRouter({
      repository: {} as any,
      authenticate: (req, _res, next) => { (req as any).actor = authSvc.verifyToken(token); next(); },
    }));

    // Same-origin Referer with path MUST pass CSRF origin guard (NOT 403 PUBLIC_ORIGIN_DENIED)
    const okRes = await request(app)
      .post('/api/mist/ai/platform-model/providers/nonexistent/test')
      .set('Host', 'bambook-admin.sylway.cloud')
      .set('Referer', 'https://bambook-admin.sylway.cloud/platform-settings?tab=ai')
      .send({});
    expect(okRes.body?.error).not.toBe('PUBLIC_ORIGIN_DENIED');
    expect(okRes.body?.error).not.toBe('COMPANY_ENTRY_ONLY');

    // Cross-origin Referer MUST still be rejected 403 PUBLIC_ORIGIN_DENIED
    const badRes = await request(app)
      .post('/api/mist/ai/platform-model/providers/nonexistent/test')
      .set('Host', 'bambook-admin.sylway.cloud')
      .set('Referer', 'https://evil.example/phish')
      .send({});
    expect(badRes.status).toBe(403);
    expect(badRes.body?.error).toBe('PUBLIC_ORIGIN_DENIED');
  });

  it('AB2-04 P1: POST /api/auth/switch-company preserves permissionCeiling on returned user and clears cookie on revoked 401', async () => {
    let revoked = false;
    const loadedUser = () => ({
      id: 'u-1', username: 'u1', displayName: 'U1', email: 'u1@example.com', status: 'active', deletedAt: null,
      primaryDeptId: 'dept-1', primaryDepartment: { id: 'dept-1', companyId: COMPANY_ID, name: '成衣部', status: 'active', headId: null },
      metadata: revoked ? { sessionsRevokedAt: new Date(Date.now() + 60_000).toISOString() } : {},
      roles: [{
        roleId: 'r-1', departmentId: 'dept-1',
        department: { id: 'dept-1', companyId: COMPANY_ID, name: '成衣部', status: 'active', headId: null },
        role: {
          id: 'r-1', code: 'role-sales', name: '业务员', companyId: COMPANY_ID,
          permissions: [{ permission: { scope: 'orders:read' } }, { permission: { scope: 'orders:write' } }],
        },
      }],
    });
    const prisma: any = {
      userAccount: {
        findFirst: vi.fn(async () => loadedUser()),
        findUnique: vi.fn(async () => loadedUser()),
      },
      companyMember: {
        findFirst: vi.fn(async () => ({
          id: 'cm-1', userId: 'u-1', companyId: COMPANY_ID, status: 'active', role: 'member',
          company: { id: COMPANY_ID, name: 'TestCo', slug: 'testco', status: 'active' },
        })),
        findUnique: vi.fn(async () => ({
          id: 'cm-1', userId: 'u-1', companyId: COMPANY_ID, status: 'active', role: 'member',
          company: { id: COMPANY_ID, name: 'TestCo', slug: 'testco', status: 'active' },
        })),
      },
      userPermissionOverrides: { findMany: vi.fn(async () => []) },
      authSessionRevocation: { findUnique: vi.fn(async () => null) },
    };
    const app = express();
    app.use(express.json());
    app.use('/api/auth', createAuthRouter({ auth: authSvc, prisma }));
    const token = authSvc.signToken({
      userId: 'u-1', username: 'u1', displayName: 'U1', role: 'member', roles: ['role-sales'],
      permissions: ['orders:read'], permissionCeiling: ['orders:read'], companyId: COMPANY_ID, primaryDeptId: 'dept-1', departmentIds: ['dept-1'],
    } as any);

    const res = await request(app).post('/api/auth/switch-company').set('Authorization', `Bearer ${token}`).send({ companyId: COMPANY_ID });
    expect(res.status).toBe(200);
    expect(res.body.user.permissionCeiling).toEqual(['orders:read']);

    revoked = true;
    const revRes = await request(app).post('/api/auth/switch-company').set('Authorization', `Bearer ${token}`).send({ companyId: COMPANY_ID });
    expect(revRes.status).toBe(401);
    const setCookies = ([] as string[]).concat(revRes.headers['set-cookie'] || []);
    expect(setCookies.some(c => c.includes('Max-Age=0') || c.includes('Expires=Thu, 01 Jan 1970'))).toBe(true);
  });

  it('AB2-06 P1 & AB2-07 P1: nested agent.proposal.create enforces emails:admin on shared accounts and agentAuditRead keeps all *:admin scopes strict', async () => {
    const s = emptyState();
    s.email.accounts.push({ id: 'acc-shared', kind: 'shared', address: 'sales@co.test', name: 'Shared' } as any);
    const repo = Object.create(MistRepository.prototype);
    repo.contract = { mistCommandPermission: mistCommandPermission };
    const authSpy = vi.fn(async (_db: any, actor: any, scope?: string) => {
      if (scope && !actor.permissions.includes(scope)) throw Object.assign(new Error(`missing ${scope}`), { status: 403 });
      return actor;
    });
    repo.authorize = authSpy;
    repo.authorizePermission = vi.fn(async (_db: any, actor: any, scope: any) => {
      if (typeof scope === 'string' && !actor.permissions.includes(scope)) throw Object.assign(new Error(`missing ${scope}`), { status: 403 });
      return actor;
    });
    const nonAdminActor = makeActor(['emails:write', 'emails:read', 'ai:chat'], 'u-nonadmin');
    const row: any = { id: 'ws-1', state: s, revision: 1 };

    // Nested proposal attempting to overwrite a shared mailbox with kind='personal' MUST require emails:admin
    await expect(
      repo.authorizeCompoundCommand({}, nonAdminActor, {
        type: 'agent.proposal.create',
        payload: { command: { type: 'email.account.save', payload: { id: 'acc-shared', input: { kind: 'personal', address: 'sales@co.test' } } } },
      }, row),
    ).rejects.toThrow(/missing emails:admin/);

    // AB2-07: scopeReadable requires exact *:admin scope, NOT *:read
    const readOnlyActor = makeActor(['emails:read', 'pricing:read', 'reports:read'], 'u-ro');
    const adminActor = makeActor(['emails:admin', 'pricing:admin', 'reports:admin'], 'u-adm');
    expect(readableCommand({ type: 'email.account.save', payload: { input: { kind: 'shared' } } } as any, readOnlyActor, mistCommandPermission)).toBe(false);
    expect(readableCommand({ type: 'email.account.save', payload: { input: { kind: 'shared' } } } as any, adminActor, mistCommandPermission)).toBe(true);
    expect(readableCommand({ type: 'market.marginFloor.set', payload: {} } as any, readOnlyActor, mistCommandPermission)).toBe(false);
    expect(readableCommand({ type: 'market.marginFloor.set', payload: {} } as any, adminActor, mistCommandPermission)).toBe(true);
  });

  it('AB2-08, AB2-09, AB2-10, AB2-11 & AB2-13: risk handover, revenue split correction writeoffs, cancel pending line approvals / voidOrder RFQs & expenses, closed-line RFQ guard, and order.create confirmationFileIds', () => {
    // AB2-08: independent sample fee invoice risk.save follows current customer owner after handover
    const s1 = emptyState();
    s1.customers.push({ id: 'c-1', code: 'C-1', name: 'Nordic', ownerId: 'u-sales-2', owner: '陈明' } as any);
    (s1 as any).sampleRequests = [{ id: 'sr-1', customerId: 'c-1', requesterId: 'u-sales-1', requester: '周宁', state: 'closed' }];
    s1.invoices.push({ id: 'inv-sr', code: 'SF-1', orderId: '', customerId: 'c-1', customer: 'Nordic', sampleRequestId: 'sr-1', currency: 'USD', amount: 100, open: 100, due: '2026-12-01' } as any);
    expect(() => applyRiskCommand(s1, s1.platform.risks, {
      type: 'platform.risk.save',
      payload: { level: 'warning', title: '逾期', basis: '测试', owner: '周宁', source: { kind: 'invoice', id: 'inv-sr' } },
    }, makeCtx({ actorId: 'u-sales-1', actorName: '周宁' }))).toThrow(/只能登记本人负责/);
    const createdRisk = applyRiskCommand(s1, s1.platform.risks, {
      type: 'platform.risk.save',
      payload: { level: 'warning', title: '逾期', basis: '测试', owner: '陈明', source: { kind: 'invoice', id: 'inv-sr' } },
    }, makeCtx({ actorId: 'u-sales-2', actorName: '陈明' }));
    expect(createdRisk.id).toBeTruthy();

    // AB2-09: orderRevenueSplit deducts unreversed correction writeoffs
    const s2 = emptyState();
    s2.orders.push({ id: 'o-rev', code: 'SO-REV', customerId: 'c-1', customer: 'Nordic', type: 'garment', qty: 10, amount: 1000, currency: 'CNY', tradeScope: 'domestic', governance: { status: 'approved', contract: { kind: 'standard' } } } as any);
    s2.invoices.push({
      id: 'inv-rev', code: 'DVI-1', orderId: 'o-rev', customerId: 'c-1', customer: 'Nordic',
      currency: 'CNY', amount: 1130, open: 904, due: '2026-12-30', issuedAt: '2026-12-01', financeStatus: 'confirmed',
      invoiceKind: 'domestic_vat', vatRate: 13, taxAmount: 130,
      writeoffs: [{ id: 'wo-c1', kind: 'correction', amount: 226, currency: 'CNY', reason: '红冲', at: '2026-12-10T00:00:00Z', actor: '财务' }],
    } as any);
    const split = orderRevenueSplit(s2, 'o-rev', 'period', '2026-12', '2026-12-28');
    // Net invoiced = 1000 - 200 = 800 CNY; invoicedSame = 1130 - 226 = 904; orderAmt = 1000 -> uninvoiced = 96 CNY
    expect(split.invoicedCny).toBe(800);
    expect(split.uninvoicedCny).toBe(96);

    // AB2-10a: approving whole-order cancellation automatically settles pending line closure & overShip reviews (no zombie pending reviews)
    const s3 = emptyState();
    s3.orders.push({
      id: 'o-can', code: 'SO-CAN', customerId: 'c-1', customer: 'Nordic', type: 'garment', qty: 10, amount: 1000, currency: 'USD', ownerId: 'u-sales-1', owner: '周宁',
      governance: { status: 'approved', effectiveVersion: 1, rounds: [], contract: { kind: 'external', paymentMethod: 'TT', terms: 'T/T', incoterm: 'FOB', confirmationFileIds: [], confirmationEmailIds: [] } },
    } as any);
    s3.orderLines.push({
      id: 'ol-can', orderId: 'o-can', name: 'Coat', style: 'S1', qty: 10, unit: '件', price: 100, amount: 1000,
      closure: { id: 'cl-1', status: 'pending', quantity: 0, ordered: 10, min: 10, max: 10, reason: '结案', requesterId: 'u-sales-1', requesterName: '周宁', requestedAt: '2026-12-28T04:00:00Z', reviewerIds: ['u-boss'] },
      overShips: [{ id: 'os-1', status: 'pending', quantity: 12, ordered: 10, max: 10, excess: 2, reason: '超量', requesterId: 'u-sales-1', requesterName: '周宁', requestedAt: '2026-12-28T04:00:00Z', reviewerIds: ['u-boss'] }],
    } as any);
    const reqCtx = makeCtx({ authority: { orderReviewerIds: { garment: ['u-boss'], fabric: ['u-boss'] } } as any });
    const reqRes = applyOrderGovernanceCommand(s3, { type: 'order.governance.requestCancel', payload: { orderId: 'o-can', reason: '客户取消' } }, reqCtx);
    const cancelId = String(reqRes.reviewId || '').replace('order-cancel:', '');
    applyOrderGovernanceCommand(s3, { type: 'order.governance.decide', payload: { id: cancelReviewEntity('o-can', cancelId), decision: 'approved', note: '批准取消' } }, makeCtx({ actorId: 'u-boss', actorName: '老板', authority: { orderReviewerIds: { garment: ['u-boss'], fabric: ['u-boss'] } } as any }));
    expect((s3.orderLines[0] as any).closure.status).toBe('rejected');
    expect((s3.orderLines[0] as any).closure.note).toMatch(/订单已取消/);
    expect((s3.orderLines[0] as any).overShips[0].status).toBe('rejected');

    // AB2-10b: voidOrder blocks active RFQ and unvoided order expense
    const s4 = emptyState();
    s4.orders.push({
      id: 'o-vd', code: 'SO-VD', customerId: 'c-1', customer: 'Nordic', type: 'garment', qty: 10, amount: 1000, currency: 'USD', ownerId: 'u-sales-1', owner: '周宁',
      governance: { status: 'draft', effectiveVersion: 0, rounds: [], contract: { kind: 'standard', paymentMethod: 'tt', terms: 'T/T', incoterm: 'FOB', confirmationFileIds: [], confirmationEmailIds: [] } },
    } as any);
    (s4 as any).rfqs = [{ id: 'rfq-1', orderId: 'o-vd', state: 'open' }];
    expect(() => applyOrderGovernanceCommand(s4, { type: 'order.governance.void', payload: { orderId: 'o-vd', reason: '作废' } }, makeCtx())).toThrow(/未取消的询价单/);
    (s4 as any).rfqs = [];
    (s4 as any).orderCosts = { expenses: [{ id: 'exp-1', shares: [{ orderId: 'o-vd', amount: 50 }] }] };
    expect(() => applyOrderGovernanceCommand(s4, { type: 'order.governance.void', payload: { orderId: 'o-vd', reason: '作废' } }, makeCtx())).toThrow(/未作废的订单费用/);

    // AB2-11: assertRfqSourceOpen blocks reopening RFQ on a closed order line
    const s5 = emptyState();
    s5.orders.push({ id: 'o-rfq', code: 'SO-RFQ', customerId: 'c-1', customer: 'Nordic', type: 'garment', governance: { status: 'approved', contract: { kind: 'standard' } } } as any);
    s5.orderLines.push({ id: 'ol-closed', orderId: 'o-rfq', name: 'Coat', style: 'S1', qty: 10, unit: '件', closure: { id: 'c1', status: 'closed' } } as any);
    (s5 as any).rfqs = [{ id: 'rfq-closed', code: 'RFQ-1', orderId: 'o-rfq', lineId: 'ol-closed', state: 'cancelled', domain: 'garment', quantity: 10, unit: '件', currency: 'CNY', due: '2026-12-30', quotes: [], invitedSupplierIds: [] }];
    expect(() => applyRfqCommand(s5, { type: 'rfq.reopen', payload: { id: 'rfq-closed', deadline: '2026-12-29', reason: '重开' } } as any, makeCtx())).toThrow(/结案/);

    // AB2-13: createMistOrderRecords rejects missing confirmationFileIds
    const s6 = emptyState();
    s6.customers.push({ id: 'c-1', code: 'C-1', name: 'Nordic' } as any);
    expect(() => createMistOrderRecords(s6, {
      customerId: 'c-1', type: 'garment', season: '2026AW', currency: 'USD', due: '2026-12-31',
      lines: [{ name: 'Coat', style: 'S1', qty: 10, unit: '件', price: 100 }],
      governance: { kind: 'external', paymentMethod: 'TT', terms: 'T/T', incoterm: 'FOB', confirmationFileIds: ['missing-file-id'] },
    } as any, makeCtx())).toThrow(/确认附件不存在/);
  });
});
