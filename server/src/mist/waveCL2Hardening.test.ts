import { describe, expect, it, vi } from 'vitest';
import express from 'express';
import request from 'supertest';
import { createAuthService, type TokenPayload } from '../auth/service';
import { createAdminRouter } from '../admin/route';
import { createAuthRouter } from '../auth/route';
import { createMistRouter } from './route';
import { runWithCompanyContext } from '../auth/requestCompanyContext';
import { createMistState, type MistContext, type MistState } from '../shared/mistWorkspace';
import { applyOrderGovernanceCommand, orderChangeIncreasesExposure } from '../shared/mistOrderGovernance';
import { customerStatementFileIds, restrictedSensitiveFiles, sensitiveOriginalFileIds } from './filePrivacy';
import { projectState } from './access';
import { agentGet } from './agentRead';
import { currentOrderLineWriteActor, requireOrderLineWriteIdentity } from '../orders/orderLineWriteAccess';
import { loadOrderQueryReadAccess } from '../orders/orderQueryReadAccess';
import { createApprovalRoutingService } from '../approvals/approvalRoutingService';
import { resolveQuotationBusinessLeader } from '../approvals/quotationBusinessLeader';
import { mistApprovalAuthority } from './context';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

let seq = 0;
const makeCtx = (): MistContext => ({
  id: () => `cl2-${++seq}`,
  now: '2027-01-01T08:00:00Z',
  actorId: 'u-1',
  actorName: 'CL2Tester',
  authority: { orderReviewerIds: { fabric: ['u-rev'], garment: ['u-rev'] } } as any,
});

function makeActor(overrides: Partial<TokenPayload> = {}): TokenPayload {
  return {
    userId: 'u-1',
    username: 'tester',
    displayName: 'Tester',
    roles: ['sales'],
    roleIds: ['role-sales'],
    departmentIds: ['d-1'],
    permissions: ['orders:read', 'orders:write', 'invoices:read', 'aftersales:read', 'relations:read', 'customs:read', 'production:read', 'suppliers:read'],
    authorizationLoaded: true,
    companyId: '11111111-1111-4111-8111-111111111111',
    ...overrides,
  };
}

describe('Wave CL2 — Backend 0-DDL Security, Privacy, Bounded Queries & Exposure Hardening (CL2-01..CL2-10)', () => {
  it('CL2-01: admin/route.ts rejects agent actors globally with 403 FORBIDDEN even with users:admin + audit:export', async () => {
    const auth = createAuthService();
    const companyId = '11111111-1111-4111-8111-111111111111';
    const agentToken = auth.signToken({
      userId: 'u-admin',
      roles: ['owner'],
      roleIds: ['role-super-admin'],
      permissions: ['users:read', 'users:admin', 'audit:export'],
      departmentIds: [],
      companyId,
      authorizationLoaded: true,
      actorKind: 'agent',
    } as any);
    const prisma: any = {
      userAccount: { findMany: vi.fn().mockResolvedValue([]), findUnique: vi.fn().mockResolvedValue(null) },
      auditLog: { findMany: vi.fn().mockResolvedValue([]) },
    };
    const app = express();
    app.use(express.json());
    app.use('/admin', createAdminRouter({ prisma, requireAuth: true }));

    for (const reqCall of [
      request(app).get('/admin/users').set('Authorization', `Bearer ${agentToken}`),
      request(app).post('/admin/users/22222222-2222-4222-8222-222222222222/reset-password').set('Authorization', `Bearer ${agentToken}`).send({}),
      request(app).get('/admin/audit-logs/export').set('Authorization', `Bearer ${agentToken}`),
      request(app).get('/admin/order-approval-authorities').set('Authorization', `Bearer ${agentToken}`),
    ]) {
      const res = await reqCall;
      expect(res.status).toBe(403);
      expect(res.body.error).toBe('FORBIDDEN');
    }
    expect(prisma.userAccount.findMany).not.toHaveBeenCalled();
  });

  it('CL2-02: auth/route.ts blocks agent & restricted permissionCeiling on 5 self-service routes and checks isCurrentSessionRevoked inside tx', async () => {
    const auth = createAuthService();
    const companyId = '11111111-1111-4111-8111-111111111111';
    const passwordHash = await auth.hashPassword('CurrentPass!123');
    let revokedInTx = false;
    const userRow = {
      id: 'u-self',
      displayName: 'Self User',
      email: 'self@example.test',
      passwordHash,
      status: 'active',
      deletedAt: null,
      metadata: { credentialVersion: 'cv-1' },
      roles: [],
      primaryDepartment: null,
    };
    const updateMock = vi.fn().mockResolvedValue(userRow);
    const prisma: any = {
      authSessionRevocation: {
        findUnique: vi.fn().mockImplementation(async () => (revokedInTx ? { expiresAt: new Date(Date.now() + 60000) } : null)),
      },
      userAccount: {
        findUnique: vi.fn().mockResolvedValue(userRow),
        findFirst: vi.fn().mockResolvedValue(null),
        update: updateMock,
      },
      $transaction: vi.fn().mockImplementation(async (fn: any) => fn({
        $queryRaw: vi.fn().mockResolvedValue([{ id: userRow.id }]),
        userAccount: {
          findUnique: vi.fn().mockResolvedValue(userRow),
          findFirst: vi.fn().mockResolvedValue(null),
          update: updateMock,
        },
        authSessionRevocation: {
          findUnique: vi.fn().mockResolvedValue({ expiresAt: new Date(Date.now() + 60000) }),
        },
      })),
    };
    const verification: any = {
      verifyCode: vi.fn().mockResolvedValue({ ok: true }),
      issueCode: vi.fn().mockResolvedValue({ ok: true }),
    };
    const app = express();
    app.use(express.json());
    app.use('/auth', createAuthRouter({ prisma, verification, loginRateLimit: false, passwordVerifyRateLimit: false }));

    const restrictedToken = auth.signToken({
      userId: userRow.id,
      roles: ['sales'],
      permissions: ['orders:read'],
      departmentIds: [],
      companyId,
      sessionId: 'sess-ceil',
      credentialVersion: 'cv-1',
      permissionCeiling: ['orders:read'],
    } as any);
    const agentToken = auth.signToken({
      userId: userRow.id,
      roles: ['sales'],
      permissions: ['orders:read'],
      departmentIds: [],
      companyId,
      sessionId: 'sess-agent',
      credentialVersion: 'cv-1',
      actorKind: 'agent',
    } as any);

    expect((await request(app).post('/auth/switch-company').set('Authorization', `Bearer ${agentToken}`).send({ companyId })).status).toBe(403);
    expect((await request(app).patch('/auth/me').set('Authorization', `Bearer ${agentToken}`).send({ displayName: 'New Name' })).status).toBe(403);
    for (const tok of [restrictedToken, agentToken]) {
      expect((await request(app).post('/auth/logout-all').set('Authorization', `Bearer ${tok}`)).status).toBe(403);
      expect((await request(app).post('/auth/change-password').set('Authorization', `Bearer ${tok}`).send({ currentPassword: 'CurrentPass!123', newPassword: 'NewStrongPass!456' })).status).toBe(403);
      expect((await request(app).post('/auth/change-email').set('Authorization', `Bearer ${tok}`).send({ currentPassword: 'CurrentPass!123', newEmail: 'new@example.test', code: '123456' })).status).toBe(403);
    }

    // Single-device revocation races into tx during change-password & change-email -> 401 SESSION_REVOKED, zero writes
    const fullHumanToken = auth.signToken({
      userId: userRow.id,
      roles: ['sales'],
      permissions: ['*'],
      departmentIds: [],
      companyId,
      sessionId: 'sess-race',
      credentialVersion: 'cv-1',
    } as any);
    revokedInTx = false;
    const pwdRace = await request(app)
      .post('/auth/change-password')
      .set('Authorization', `Bearer ${fullHumanToken}`)
      .send({ currentPassword: 'CurrentPass!123', newPassword: 'NewStrongPass!456' });
    expect(pwdRace.status).toBe(401);
    expect(pwdRace.body.error).toBe('SESSION_REVOKED');

    const emailRace = await request(app)
      .post('/auth/change-email')
      .set('Authorization', `Bearer ${fullHumanToken}`)
      .send({ currentPassword: 'CurrentPass!123', newEmail: 'new@example.test', code: '123456' });
    expect(emailRace.status).toBe(401);
    expect(emailRace.body.error).toBe('SESSION_REVOKED');
    expect(updateMock).not.toHaveBeenCalled();
  });

  it('CL2-03: mist/route.ts platformAdmin rejects restricted permissionCeiling & no-prisma agent fallback', async () => {
    const auth = createAuthService();
    const repository: any = {
      currentActor: vi.fn(),
    };
    const app = express();
    app.use(express.json());
    app.use('/mist', createMistRouter({ repository, requireAuth: true } as any));

    const restrictedPlatformToken = auth.signToken({
      userId: 'u-plat',
      roles: ['owner'],
      permissions: ['*'],
      departmentIds: [],
      permissionCeiling: ['orders:read'],
    } as any);
    const agentOwnerToken = auth.signToken({
      userId: 'u-plat',
      roles: ['owner'],
      permissions: ['*'],
      departmentIds: [],
      actorKind: 'agent',
    } as any);

    const r1 = await request(app).get('/mist/ai/platform-model').set('Authorization', `Bearer ${restrictedPlatformToken}`);
    expect(r1.status).toBe(403);
    const r2 = await request(app).get('/mist/ai/platform-model').set('Authorization', `Bearer ${agentOwnerToken}`);
    expect(r2.status).toBe(403);
  });

  it('CL2-04: customerStatements without remit are gated in filePrivacy, access.ts, and agentRead.ts', () => {
    const state = createMistState(makeCtx(), 'empty');
    state.files.push({
      id: 'f-stmt-noremit',
      name: '客户对账单-SOA-2027-0001-ACME.pdf',
      mimeType: 'application/pdf',
      size: 2048,
      sha256: 'c'.repeat(64),
      storageKey: 'k-1',
      createdAt: '2027-01-01T00:00:00Z',
    } as any);
    state.customerStatements = [{
      id: 'cs-noremit',
      customerId: 'c1',
      statementNo: 'SOA-2027-0001',
      seq: 1,
      asOf: '2027-01-01',
      totals: [{ currency: 'USD', net: '500.00' }],
      fileId: 'f-stmt-noremit',
      fileName: '客户对账单-SOA-2027-0001-SecretBuyerCorp.pdf',
      sha256: 'c'.repeat(64),
      bytes: 2048,
      templateVersion: 2,
      snapshotFingerprint: 'fp-1',
      generatedAt: '2027-01-01T00:00:00Z',
      generatedBy: 'Finance',
      generatedById: 'u-fin',
      snapshot: {
        customer: { id: 'c1', name: 'SecretBuyerCorp', code: 'SBC-01', city: 'Paris', country: 'FR', terms: 'T/T 30' },
        asOf: '2027-01-01',
        sections: [{ currency: 'USD', lines: [], unapplied: [], totalOpen: '500.00', totalUnapplied: '0.00', net: '500.00', aging: [], remit: [] }],
        issuer: {},
        statementNo: 'SOA-2027-0001',
        seq: 1,
        templateVersion: 2,
        generatedAt: '2027-01-01T00:00:00Z',
        generatedBy: 'Finance',
        generatedById: 'u-fin',
      } as any,
    }];

    expect(customerStatementFileIds(state).has('f-stmt-noremit')).toBe(true);
    expect(sensitiveOriginalFileIds(state).has('f-stmt-noremit')).toBe(true);

    const agentWithAll = makeActor({ permissions: ['invoices:read', 'relations:read'], actorKind: 'agent' as any });
    const humanNoInv = makeActor({ permissions: ['orders:read', 'relations:read'] });
    const humanWithInv = makeActor({ permissions: ['invoices:read'] });
    const humanWithInvAndRel = makeActor({ permissions: ['invoices:read', 'relations:read'] });

    expect(restrictedSensitiveFiles(state, agentWithAll).has('f-stmt-noremit')).toBe(true);
    expect(restrictedSensitiveFiles(state, humanNoInv).has('f-stmt-noremit')).toBe(true);
    expect(restrictedSensitiveFiles(state, humanWithInv).has('f-stmt-noremit')).toBe(true);
    expect(restrictedSensitiveFiles(state, humanWithInvAndRel).has('f-stmt-noremit')).toBe(false);

    // projectState redacts customer info & fileName when !relations:read
    const projectedNoRel = projectState(state, humanWithInv, () => createMistState(makeCtx(), 'empty'));
    const projectedStmt = projectedNoRel.state.customerStatements?.[0];
    expect(projectedStmt?.fileName).toBe('SOA-2027-0001.pdf');
    expect(projectedStmt?.snapshot?.customer?.name).toBe('已隐藏');
    expect(projectedStmt?.snapshot?.customer?.code).toBe('');
    expect(projectedStmt?.snapshot?.customer?.city).toBe('');

    // agentRead strips fileId for agents & redacts fileName without relations:read
    const agentRec = agentGet(state, makeActor({ permissions: ['invoices:read'], actorKind: 'agent' as any }), 'customer_statement', 'cs-noremit') as any;
    expect(agentRec.data.fileId).toBe('');
    expect(agentRec.data.fileName).toBe('SOA-2027-0001.pdf');
    expect(agentRec.data.snapshot).toBeUndefined();
  });

  it('CL2-05: orderLineWriteAccess rejects agent/platformOnly; orderQueryReadAccess rejects platformOnly and preserves agent identity', async () => {
    expect(() => requireOrderLineWriteIdentity(makeActor({ actorKind: 'agent' as any }))).toThrow();
    expect(() => requireOrderLineWriteIdentity(makeActor({ platformOnly: true }))).toThrow();
    await expect(currentOrderLineWriteActor({} as any, makeActor({ actorKind: 'agent' as any }), 'update')).rejects.toThrow();

    await expect(loadOrderQueryReadAccess({} as any, { actor: makeActor({ platformOnly: true }) })).rejects.toMatchObject({ code: 'FORBIDDEN' });

    const companyId = '11111111-1111-4111-8111-111111111111';
    const userRow = {
      id: 'u-1',
      status: 'active',
      deletedAt: null,
      primaryDeptId: 'd-1',
      primaryDepartment: { id: 'd-1', status: 'active', companyId, parentId: 'root', metadata: { businessAttributes: ['garment_business'] } },
      roles: [{
        roleId: 'role-sales',
        departmentId: 'd-1',
        department: { id: 'd-1', status: 'active', companyId, parentId: 'root', metadata: { businessAttributes: ['garment_business'] } },
        role: { id: 'role-sales', code: 'SALES', companyId, permissions: [{ permission: { scope: 'orders:read' } }] },
      }],
    };
    const prisma: any = {
      userAccount: {
        findFirst: vi.fn().mockResolvedValue(userRow),
        findUnique: vi.fn().mockResolvedValue(userRow),
        findMany: vi.fn().mockResolvedValue([]),
      },
      companyMember: { findFirst: vi.fn().mockResolvedValue({ id: 'cm-1', company: { id: companyId, status: 'active' } }), findMany: vi.fn().mockResolvedValue([]) },
      userPermissionOverrides: { findMany: vi.fn().mockResolvedValue([]) },
      department: { findMany: vi.fn().mockResolvedValue([]) },
      teamMember: { findMany: vi.fn().mockResolvedValue([]) },
      teamDataGrant: { findMany: vi.fn().mockResolvedValue([]) },
      teamShare: { findMany: vi.fn().mockResolvedValue([]) },
      relationTeamShare: { findMany: vi.fn().mockResolvedValue([]) },
      dataScopeRule: { findMany: vi.fn().mockResolvedValue([]) },
      userRole: { findMany: vi.fn().mockResolvedValue([]) },
      rolePermission: { findMany: vi.fn().mockResolvedValue([]) },
      relation: { findMany: vi.fn().mockResolvedValue([]) },
      team: { findMany: vi.fn().mockResolvedValue([]) },
      customer: { findMany: vi.fn().mockResolvedValue([]) },
    };
    const readAccess = await runWithCompanyContext(companyId, () =>
      loadOrderQueryReadAccess(prisma, {
        actor: makeActor({ companyId, actorKind: 'agent' as any, agentMode: 'read' as any, permissions: ['orders:read'] }),
      }),
    );
    expect((readAccess.actor as any)?.actorKind).toBe('agent');
    expect((readAccess.actor as any)?.agentMode).toBe('read');
  });

  it('CL2-06: assistant.ts masks broker/supplier tokens and prevents search oracle on customs, production, and claim facts', () => {
    const src = readFileSync(resolve(process.cwd(), 'src/mist/assistant.ts'), 'utf8');
    expect(src).toContain("const safeBroker = canViewSuppliers ? c.broker : (c.broker ? '已隐藏' : '');");
    expect(src).toContain('redactSupplierWarehouseText(String(c.note), [c.broker])');
    expect(src).toContain('...(canViewSuppliers ? [c.broker] : [])');
    expect(src).toContain('redactScopedFactText(p.risk, [p.factory])');
    expect(src).toContain('redactScopedFactText(hold.reason, [p.factory])');
    expect(src).toContain("const safeProblem = redactScopedFactText(String(c.problem ?? ''));");
    expect(src).toContain('matchKeys: [c.code, oc, safeProblem.slice(0, 40)]');
  });

  it('CL2-07: repository.ts#reviewFile blocks agent actors (403) and enforces companyDataScope on completed reviews', () => {
    const src = readFileSync(resolve(process.cwd(), 'src/mist/repository.ts'), 'utf8');
    expect(src).toContain("if(isAgentActor(prior))fail('FORBIDDEN','审批附件仅允许本人直接会话查看',403);");
    expect(src).toContain('private reviewTaskInScope(');
    expect(src).toContain('if (!rowScope || this.reviewTaskInScope(row.state, task!, rowScope, actor.userId))');
  });

  it('CL2-08: approvalRoutingService & quotationBusinessLeader bound all 9 findMany queries with deterministic orderBy & take', async () => {
    const userRoleFindMany = vi.fn().mockResolvedValue([{ userId: 'u-admin-1', departmentId: 'd-1' }]);
    const teamFindMany = vi.fn().mockResolvedValue([{ id: 't-1', leaderId: 'u-lead-1', department: { companyId: 'co-1' }, metadata: { businessLines: ['fabric'] } }]);
    const prisma: any = {
      userAccount: {
        findFirst: vi.fn().mockResolvedValue({ id: 'u-req', primaryDeptId: 'd-1' }),
      },
      department: {
        findUnique: vi.fn().mockResolvedValue({ id: 'd-1', status: 'active', headId: null, parentId: null, companyId: 'co-1' }),
      },
      userRole: { findMany: userRoleFindMany },
      team: { findMany: teamFindMany },
      quotation: { findFirst: vi.fn().mockResolvedValue({ id: 'q-1', ownerId: 'u-req', lines: [{ productType: 'fabric' }] }) },
    };

    const routing = createApprovalRoutingService({ prisma, companyId: 'co-1' });
    await routing.resolveReviewerChainByDepartment('u-req');
    await routing.resolveOrderMainReviewers('u-req');
    await routing.resolveClaimLeader('u-req');

    expect(userRoleFindMany.mock.calls.length).toBeGreaterThanOrEqual(4);
    for (const [arg] of userRoleFindMany.mock.calls) {
      expect(Number.isInteger(arg?.take) && arg.take > 0).toBe(true);
      expect(arg?.orderBy).toBeTruthy();
    }

    // Fail-closed when resolveClaimLeader fallback exceeds cap (CAP + 1 = 501)
    userRoleFindMany.mockClear();
    userRoleFindMany
      .mockResolvedValueOnce([{ departmentId: 'd-1' }])
      .mockResolvedValueOnce(Array.from({ length: 501 }, () => ({ userId: 'u-admin-1' })));
    await expect(routing.resolveClaimLeader('u-req')).rejects.toThrow();

    // quotationBusinessLeader bounded userRole & team queries
    const qblSrc = readFileSync(resolve(process.cwd(), 'src/approvals/quotationBusinessLeader.ts'), 'utf8');
    expect(qblSrc).toContain("orderBy: [{ createdAt: 'asc' }, { id: 'asc' }]");
    expect(qblSrc).toContain('take: OWNER_ROLE_CAP');
    expect(qblSrc).toContain('take: TEAM_CAP');
  });

  it('CL2-09: context.ts & repository.ts#internalReceivers chunk >200 IDs with orderBy/take and fall back cleanly on 1:N cap', async () => {
    const companyId = '11111111-1111-4111-8111-111111111111';
    const manyIds = Array.from({ length: 205 }, (_, i) => `u-${i}`);
    const cmFindMany = vi.fn().mockImplementation(async (args: any) =>
      (args.where.userId.in as string[]).map(id => ({ userId: id, company: { id: companyId, status: 'active' } })),
    );
    const uaFindMany = vi.fn().mockImplementation(async (args: any) =>
      (args.where.id.in as string[]).map(id => ({
        id,
        displayName: id,
        status: 'active',
        deletedAt: null,
        roles: [{ departmentId: 'd-1', department: { id: 'd-1', companyId }, role: { id: 'r1', code: 'SALES', companyId, permissions: [{ permission: { scope: 'orders:read' } }] } }],
        primaryDepartment: { id: 'd-1', companyId },
      })),
    );
    const ovFindMany = vi.fn().mockResolvedValue([]);
    const deptFindMany = vi.fn().mockResolvedValue([]);
    const db: any = {
      companyMember: { findMany: cmFindMany },
      userAccount: { findMany: uaFindMany, findFirst: vi.fn().mockResolvedValue(null) },
      userPermissionOverrides: { findMany: ovFindMany },
      department: { findMany: deptFindMany, findUnique: vi.fn().mockResolvedValue(null) },
      userRole: { findMany: vi.fn().mockResolvedValue([]) },
    };
    const authority = await mistApprovalAuthority(
      db,
      makeActor({ companyId }),
      'payable.request.submit',
      manyIds,
    );
    expect(authority).toBeTruthy();
    expect(cmFindMany).toHaveBeenCalledTimes(2);
    expect(uaFindMany).toHaveBeenCalledTimes(2);
    for (const call of [...cmFindMany.mock.calls, ...uaFindMany.mock.calls, ...ovFindMany.mock.calls, ...deptFindMany.mock.calls]) {
      expect(call[0]?.orderBy).toEqual({ id: 'asc' });
      expect(Number.isInteger(call[0]?.take) && call[0].take > 0).toBe(true);
    }

    const repoSrc = readFileSync(resolve(process.cwd(), 'src/mist/repository.ts'), 'utf8');
    expect(repoSrc).toContain('let overridesTruncated = false;');
    expect(repoSrc).toContain('take: OVERRIDE_CAP,');
  });

  it('CL2-10: orderChangeIncreasesExposure & mistOrderGovernance block exposure-increasing changes on archived/held customers while exempting decreases/notes/rejection', () => {
    const ctx = makeCtx();
    const state = createMistState(ctx, 'empty');
    state.files.push({ id: 'f-po', name: 'po.pdf', mimeType: 'application/pdf', size: 10, storageKey: 'k', createdAt: ctx.now } as any);
    state.customers = [{ id: 'c1', code: 'C-01', name: 'Held Buyer', country: 'US', city: 'NY', currency: 'USD', status: 'active' } as any];
    state.market.relations = [{
      id: 'rel-c1',
      name: 'Held Buyer',
      category: 'Customer',
      customerId: 'c1',
      status: 'active',
      hold: { reason: '超期未回款冻结', at: ctx.now, actor: 'Finance', actorId: 'u-fin' },
      aliases: [],
    } as any];
    state.market.products = [{ id: 'p1', code: 'PRD-1', name: 'Cotton Twill', type: 'fabric', status: 'active', unit: 'm' } as any];
    const baseContract: any = {
      kind: 'external',
      poNumber: 'PO-100',
      confirmationFileIds: ['f-po'],
      paymentMethod: 'TT',
      paymentNote: '30/70',
      preShipmentPercent: 30,
      incoterm: 'FOB',
      deliveryPlace: 'Shanghai',
      tolerancePlus: 5,
      toleranceMinus: 5,
    };
    const baseLine: any = {
      id: 'ol-1',
      orderId: 'ord-1',
      style: 'PRD-1',
      name: 'Cotton Twill',
      qty: 100,
      unit: 'm',
      price: 10,
      sourceProductId: 'p1',
      made: 0,
      qc: 0,
    };
    const approvedSnap: any = {
      orderId: 'ord-1',
      code: 'SO-27-001',
      type: 'fabric',
      customerId: 'c1',
      customer: 'Held Buyer',
      season: 'SS27',
      currency: 'USD',
      due: '2027-06-01',
      contract: structuredClone(baseContract),
      lines: [structuredClone(baseLine)],
    };
    const order: any = {
      id: 'ord-1',
      code: 'SO-27-001',
      type: 'fabric',
      customerId: 'c1',
      customer: 'Held Buyer',
      season: 'SS27',
      currency: 'USD',
      due: '2027-06-01',
      lines: 1,
      qty: 100,
      amount: 1000,
      state: '已批准待履约',
      ownerId: 'u-1',
      owner: 'CL2Tester',
      governance: {
        status: 'approved',
        contract: structuredClone(baseContract),
        effectiveVersion: 1,
        approvedSnapshot: structuredClone(approvedSnap),
        rounds: [],
      },
    };
    state.orders.push(order);
    state.orderLines.push(structuredClone(baseLine));

    // Pure function checks
    expect(orderChangeIncreasesExposure(state, order, { ...approvedSnap, lines: [{ ...baseLine, qty: 120 }] })).toBe(true);
    expect(orderChangeIncreasesExposure(state, order, { ...approvedSnap, lines: [{ ...baseLine, price: 11 }] })).toBe(true);
    expect(orderChangeIncreasesExposure(state, order, { ...approvedSnap, currency: 'EUR' })).toBe(true);
    expect(orderChangeIncreasesExposure(state, order, { ...approvedSnap, lines: [{ ...baseLine }, { ...baseLine, id: 'ol-2', qty: 10 }] })).toBe(true);
    expect(orderChangeIncreasesExposure(state, order, { ...approvedSnap, lines: [{ ...baseLine, qty: 80 }] })).toBe(false);
    expect(orderChangeIncreasesExposure(state, order, { ...approvedSnap, due: '2027-06-15', lines: [{ ...baseLine, note: 'revised date' }] })).toBe(false);

    // Increasing qty change -> submit blocked by hold
    order.governance.changeDraft = {
      contract: structuredClone(baseContract),
      orderPatch: { season: 'SS27', currency: 'USD', due: '2027-06-01' },
      lines: [{ ...baseLine, qty: 150 }],
      reason: '加单',
      status: 'draft',
    };
    expect(() => applyOrderGovernanceCommand(state, { type: 'order.governance.submit', payload: { orderId: 'ord-1' } }, ctx)).toThrow(/超期未回款冻结/);

    // Decreasing qty change -> submit & approve both succeed despite customer hold
    order.governance.changeDraft = {
      contract: structuredClone(baseContract),
      orderPatch: { season: 'SS27', currency: 'USD', due: '2027-06-10' },
      lines: [{ ...baseLine, qty: 80 }],
      reason: '减量',
      status: 'draft',
    };
    const subRes = applyOrderGovernanceCommand(state, { type: 'order.governance.submit', payload: { orderId: 'ord-1' } }, ctx);
    expect(subRes.reviewId).toBeTruthy();

    const reviewerCtx: MistContext = { ...ctx, actorId: 'u-rev', actorName: 'Reviewer' };
    applyOrderGovernanceCommand(state, { type: 'order.governance.decide', payload: { id: 'ord-1', decision: 'approved', note: '同意减量' } }, reviewerCtx);
    expect(order.qty).toBe(80);
    expect(order.amount).toBe(800);

    // Pending exposure-increasing round submitted before hold -> reject still succeeds, approve blocked
    state.market.relations[0].hold = undefined;
    order.governance.changeDraft = {
      contract: structuredClone(baseContract),
      orderPatch: { season: 'SS27', currency: 'USD', due: '2027-06-10' },
      lines: [{ ...baseLine, qty: 200 }],
      reason: '再次加量',
      status: 'draft',
    };
    applyOrderGovernanceCommand(state, { type: 'order.governance.submit', payload: { orderId: 'ord-1' } }, ctx);
    state.market.relations[0].status = 'archived';
    expect(() => applyOrderGovernanceCommand(state, { type: 'order.governance.decide', payload: { id: 'ord-1', decision: 'approved', note: '尝试批准' } }, reviewerCtx)).toThrow(/客户已停用/);
    expect(() => applyOrderGovernanceCommand(state, { type: 'order.governance.decide', payload: { id: 'ord-1', decision: 'rejected', note: '已停用退回' } }, reviewerCtx)).not.toThrow();

    // Part A A-BE-06: price increase + qty drop, unit change, overPercent increase, looser credit & overShip blocked on held/archived customer
    expect(orderChangeIncreasesExposure(state, order, { ...approvedSnap, lines: [{ ...baseLine, qty: 70, price: 11 }] })).toBe(true);
    expect(orderChangeIncreasesExposure(state, order, { ...approvedSnap, lines: [{ ...baseLine, unit: 'roll' }] })).toBe(true);
    expect(orderChangeIncreasesExposure(state, order, { ...approvedSnap, contract: { ...baseContract, overPercent: 5 } })).toBe(true);
    expect(orderChangeIncreasesExposure(state, order, { ...approvedSnap, contract: { ...baseContract, paymentMethod: 'OA' } })).toBe(true);
    expect(orderChangeIncreasesExposure(state, order, { ...approvedSnap, contract: { ...baseContract, preShipmentPercent: 10 } })).toBe(true);
    expect(() => applyOrderGovernanceCommand(state, { type: 'order.governance.requestOverShip', payload: { orderId: 'ord-1', lineId: 'ol-1', quantity: 100, reason: '超装' } }, ctx)).toThrow(/客户已停用/);
  });

  it('Part A BE polish (A-BE-01..A-BE-05, A-BE-07): reviewTaskInScope claim/risk target.id, auth /refresh & /companies & send-code & logout-all, next.files rename, assistant boundary regex & oracle', async () => {
    // A-BE-01 & A-BE-02
    const repoSrc = readFileSync(resolve(process.cwd(), 'src/mist/repository.ts'), 'utf8');
    expect(repoSrc).toContain("case 'claim': return Boolean(task.target?.id && visible.get('platform.claims')?.has(task.target.id));");
    expect(repoSrc).toContain("case 'risk': return Boolean(task.target?.id && visible.get('platform.risks')?.has(task.target.id));");
    expect(repoSrc).toContain('if (!isOwnerRead && rowScope && !this.reviewTaskInScope(row.state, task, rowScope, actor.userId, rowVisible ?? undefined)) {');

    // A-BE-03
    const asstSrc = readFileSync(resolve(process.cwd(), 'src/mist/assistant.ts'), 'utf8');
    expect(asstSrc).toContain('(canViewSuppliers && exactKey(c.broker, target))');
    expect(asstSrc).toContain('(canViewSuppliers && hitKey(c.broker))');
    expect(asstSrc).toContain('(?<![A-Za-z0-9_-])${escaped}(?![A-Za-z0-9_-])');

    // A-BE-04: POST /refresh, GET /companies, POST /send-code(change_email) reject agent
    const auth = createAuthService();
    const prisma: any = {
      authSessionRevocation: { findUnique: vi.fn().mockResolvedValue(null) },
      userAccount: { findUnique: vi.fn().mockResolvedValue(null), findFirst: vi.fn().mockResolvedValue(null) },
    };
    const app = express();
    app.use(express.json());
    app.use('/auth', createAuthRouter({ prisma, loginRateLimit: false, sendCodeRateLimit: false }));
    const agentTok = auth.signToken({
      userId: 'u-1',
      roles: ['sales'],
      permissions: ['*'],
      departmentIds: [],
      sessionId: 's-ag',
      actorKind: 'agent',
    } as any);
    expect((await request(app).post('/auth/refresh').set('Authorization', `Bearer ${agentTok}`)).status).toBe(403);
    expect((await request(app).get('/auth/companies').set('Authorization', `Bearer ${agentTok}`)).status).toBe(403);
    expect((await request(app).post('/auth/send-code').set('Authorization', `Bearer ${agentTok}`).send({ email: 'new@example.test', purpose: 'change_email' })).status).toBe(403);

    // A-BE-05: next.files redacts statement & credit file names when !relations:read, and customer_credit uses row.code
    const stState = createMistState(makeCtx(), 'empty');
    stState.files.push(
      { id: 'f-s1', name: '客户对账单-SOA-2027-0009-SecretBuyer.pdf', mimeType: 'application/pdf', size: 100, storageKey: 'k1', createdAt: '2027-01-01T00:00:00Z' } as any,
      { id: 'f-c1', name: '贷项通知单-CN-2027-0001-SecretBuyer.pdf', mimeType: 'application/pdf', size: 100, storageKey: 'k2', createdAt: '2027-01-01T00:00:00Z' } as any,
    );
    stState.customerStatements = [{
      id: 'cs-9', customerId: 'c1', statementNo: 'SOA-2027-0009', seq: 9, asOf: '2027-01-01', totals: [],
      fileId: 'f-s1', fileName: '客户对账单-SOA-2027-0009-SecretBuyer.pdf', sha256: 'd'.repeat(64), bytes: 100,
      templateVersion: 2, snapshotFingerprint: 'fp', generatedAt: '2027-01-01T00:00:00Z', generatedBy: 'Fin', generatedById: 'u-fin',
      snapshot: { customer: { id: 'c1', name: 'SecretBuyer', code: 'SB', city: 'NYC', country: 'US', terms: 'TT' }, sections: [] } as any,
    }];
    stState.platform.credits.push({
      id: 'cr-1', code: 'CN-2027-0001', claimId: 'cl-1', orderId: 'o-1', customerId: 'c1', currency: 'USD', amount: 50,
      sourceVersions: [{ id: 'sv-1', version: 1, customerName: 'SecretBuyer' }],
      printVersions: [{ id: 'pv-1', version: 2, fileId: 'f-c1', fileName: '贷项通知单-CN-2027-0001-SecretBuyer.pdf', snapshot: { customer: { id: 'c1', name: 'SecretBuyer', city: 'NYC', country: 'US' } } }],
    } as any);
    const noRelHuman = makeActor({ permissions: ['invoices:read', 'aftersales:read'] });
    const proj = projectState(stState, noRelHuman, () => createMistState(makeCtx(), 'empty'));
    expect(proj.state.files.find(f => f.id === 'f-s1')).toBeUndefined();
    expect(proj.state.files.find(f => f.id === 'f-c1')).toBeUndefined();
    expect(proj.state.customerStatements?.[0]?.fileId).toBe('');
    expect(proj.state.customerStatements?.[0]?.fileName).toBe('SOA-2027-0009.pdf');
    expect(proj.state.platform.credits[0]?.printVersions?.[0]?.fileId).toBe('');
    expect(proj.state.platform.credits[0]?.printVersions?.[0]?.fileName).toBe('CN-2027-0001-v2.pdf');
    const agCr = agentGet(stState, makeActor({ permissions: ['aftersales:read'], actorKind: 'agent' as any }), 'customer_credit', 'cr-1') as any;
    expect(agCr.data.sourceVersions[0].customerName).toBe('已隐藏');
    expect(agCr.data.printVersions[0].fileId).toBe('');
    expect(agCr.data.printVersions[0].fileName).toBe('CN-2027-0001-v2.pdf');

    // A-BE-07: tie-breaker orderBy & fail-closed on REQUESTER_ROLE_CAP (CAP + 1)
    const routingSrc = readFileSync(resolve(process.cwd(), 'src/approvals/approvalRoutingService.ts'), 'utf8');
    expect(routingSrc).toContain('if (rows.length > REQUESTER_ROLE_CAP)');
  });
});
