import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import express from 'express';
import request from 'supertest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import * as contract from '../shared/mistWorkspace';
import { applyMistCommand, createMistState, type MistContext, type MistState } from '../shared/mistWorkspace';
import { applyPayablesCommand } from '../shared/mistPayables';
import { buildAuthTokenPayload } from '../auth/tokenHelpers';
import { maskCommandOutputResult, projectState } from './access';
import { createHRRouter } from '../hr/route';
import { createAdminRouter } from '../admin/route';
import { createAuthService } from '../auth/service';
import { SYSTEM_ROLE_IDS } from '../_shared/rolePermissionMatrix';
import { MistPrivateFiles } from './files';
import { MistRepository } from './repository';
import { MemoryMistDatabase, testActor, testAuthority } from './__tests__/support';
import type { TokenPayload } from '../auth/service';

function mkActor(userId: string, permissions: string[], extra: Partial<TokenPayload> & Record<string, unknown> = {}): TokenPayload {
  return {
    userId,
    displayName: userId,
    roles: [],
    roleIds: [],
    departmentIds: [],
    permissions,
    ...extra,
  } as TokenPayload;
}

vi.mock('./context', () => ({
  mistApprovalAuthority: async () => ({
    supplier: {},
    claimReviewerId: 'reviewer',
    businessReviewerId: 'reviewer',
    orderReviewerIds: { garment: ['reviewer'], fabric: ['reviewer'] },
  }),
  mistQcTransferAuthority: async () => ({ qcAssigneeIds: { garment: [], fabric: [] } }),
}));

const COMPANY_A = '88888888-8888-4888-8888-888888888881';
const COMPANY_B = '88888888-8888-4888-8888-888888888882';

function baseCtx(overrides?: Partial<MistContext>): MistContext {
  let seq = 0;
  return {
    id: () => `ar2-${++seq}`,
    consumeBusinessNumber: (prefix: string) => `${prefix}-2026-${String(++seq).padStart(4, '0')}`,
    now: '2026-10-20T08:00:00Z',
    actorId: 'u-owner',
    actorName: 'Owner',
    members: [
      { id: 'u-owner', name: 'Owner', active: true, groups: ['fabric', 'garment'] },
      { id: 'u-mgr-a', name: 'Dept A Manager', active: true, groups: ['fabric'] },
      { id: 'u-sales-a', name: 'Sales A', active: true, groups: ['fabric'] },
      { id: 'u-sales-b', name: 'Sales B', active: true, groups: ['fabric'] },
    ],
    ...overrides,
  };
}

function makeBaseState(): MistState {
  const ctx = baseCtx();
  const state = createMistState(ctx, 'empty');
  state.settings.businessClock = { mode: 'fixed', at: '2026-10-20T08:00:00Z', timezone: 'Asia/Shanghai' };
  state.customers.push(
    {
      id: 'cust-a', name: 'Alpha Buyer', code: 'CA', country: 'SE', city: 'Stockholm', industry: 'Apparel',
      owner: 'Sales A', ownerId: 'u-sales-a', grade: 'A', currency: 'USD', terms: 'TT 30', incoterm: 'FOB',
      categories: '面料', creditLimit: 100000, since: '2026-01-01',
    },
    {
      id: 'cust-b', name: 'Beta Buyer', code: 'CB', country: 'US', city: 'NYC', industry: 'Apparel',
      owner: 'Sales B', ownerId: 'u-sales-b', grade: 'A', currency: 'USD', terms: 'TT 30', incoterm: 'FOB',
      categories: '面料', creditLimit: 100000, since: '2026-01-01',
    },
  );
  state.market.relations.push(
    { id: 'rel-a', category: 'Customer', customerId: 'cust-a', supplierId: '', name: 'Alpha Buyer', country: 'SE', address: '', aliases: [], status: 'active', contacts: [], fileIds: [], note: '', createdAt: ctx.now, updatedAt: ctx.now } as any,
    { id: 'rel-b', category: 'Customer', customerId: 'cust-b', supplierId: '', name: 'Beta Buyer', country: 'US', address: '', aliases: [], status: 'active', contacts: [], fileIds: [], note: '', createdAt: ctx.now, updatedAt: ctx.now } as any,
  );
  state.market.suppliers.push({
    id: 'sup-1', code: 'S1', name: 'Mill One', type: '面料厂', country: 'CN', address: 'Zone A',
    capabilities: '织造', capacity: 10000, capacityUnit: '米', leadDays: 15, status: 'active',
    contacts: [], fileIds: [], note: '', createdAt: ctx.now, updatedAt: ctx.now,
    bankAccounts: [{ id: 'sba-1', currency: 'USD', bankName: 'BOC', accountName: 'Mill One Co', accountNo: '6222021234567890123', swift: 'BKCHCNBJ110', verification: 'Verified', addedAt: ctx.now, addedBy: 'Owner', state: 'active' }],
  } as any);
  state.files.push(
    { id: 'file-png-1', name: 'seal.png', mimeType: 'image/png', size: 100, sha256: 'abc', uploadedAt: ctx.now, uploadedBy: 'Owner' } as any,
    { id: 'file-po-1', name: 'po.pdf', mimeType: 'application/pdf', size: 200, sha256: 'def', uploadedAt: ctx.now, uploadedBy: 'Owner' } as any,
  );
  state.orders.push(
    {
      id: 'ord-1', code: 'SO-F-26-001', customerId: 'cust-a', customer: 'Alpha Buyer', type: 'fabric', season: 'AW26',
      currency: 'USD', amount: 10000, qty: 1000, due: '2026-12-01', owner: 'Sales A', ownerId: 'u-sales-a',
      state: '执行中', tone: 'accent', progress: 20, createdAt: ctx.now,
      governance: { status: 'approved', contract: { kind: 'external', poNumber: 'PO-1', paymentMethod: 'TT', paymentNote: 'TT 30', depositPercent: 0, preShipmentPercent: 0, incoterm: 'FOB', deliveryPlace: 'Shanghai', overPercent: 5, shortPercent: 5, confirmationFileIds: ['file-po-1'] }, rounds: [], history: [] },
    } as any,
    {
      id: 'ord-2', code: 'SO-F-26-002', customerId: 'cust-a', customer: 'Alpha Buyer', type: 'fabric', season: 'AW26',
      currency: 'USD', amount: 8000, qty: 800, due: '2026-12-10', owner: 'Sales A', ownerId: 'u-sales-a',
      state: '草稿', tone: 'neutral', progress: 0, createdAt: ctx.now,
      governance: { status: 'draft', contract: { kind: 'external', poNumber: 'PO-2', paymentMethod: 'TT', paymentNote: 'TT 30', depositPercent: 0, preShipmentPercent: 0, incoterm: 'FOB', deliveryPlace: 'Shanghai', overPercent: 5, shortPercent: 5, confirmationFileIds: ['file-po-1'] }, rounds: [], history: [] },
    } as any,
  );
  state.orderLines.push(
    { id: 'line-1', orderId: 'ord-1', style: 'FAB-1', name: 'Wool Twill', qty: 1000, unit: '米', price: 10, img: 'coat' } as any,
    { id: 'line-2', orderId: 'ord-2', style: 'FAB-2', name: 'Linen Blend', qty: 800, unit: '米', price: 10, img: 'coat' } as any,
  );
  return state;
}

describe('Wave AR2 BE 0-DDL tenant dept, scoped relations:admin, HR, payables, rebase & output masking guards', () => {
  let tempDir: string;

  beforeEach(async () => {
    tempDir = await mkdtemp(path.join(tmpdir(), 'mist-ar2-'));
  });

  afterEach(async () => {
    await rm(tempDir, { recursive: true, force: true });
  });

  it('AR2-01: buildAuthTokenPayload uses scopedUser.primaryDeptId so Company A dept UUID never leaks into Company B JWT', () => {
    const user = {
      id: 'u-multi',
      displayName: 'Multi Tenant Top User',
      primaryDeptId: 'dept-company-a-uuid',
      primaryDepartment: { id: 'dept-company-a-uuid', companyId: COMPANY_A, name: 'Sales A' },
      roles: [
        { roleId: 'role-sales@a', departmentId: 'dept-company-a-uuid', department: { id: 'dept-company-a-uuid', companyId: COMPANY_A }, role: { id: 'role-sales@a', companyId: COMPANY_A, code: 'role-sales', permissions: [{ permission: { scope: 'orders:read' } }] } },
        { roleId: 'role-admin@b', departmentId: null, department: null, role: { id: 'role-admin@b', companyId: COMPANY_B, code: 'role-admin', permissions: [{ permission: { scope: 'orders:read' } }] } },
      ],
    };

    const payloadA = buildAuthTokenPayload(user, COMPANY_A);
    const payloadB = buildAuthTokenPayload(user, COMPANY_B);

    expect(payloadA.departmentIds).toEqual(['dept-company-a-uuid']);
    expect(payloadB.departmentIds).toEqual(['company']);
    expect(payloadB.departmentIds).not.toContain('dept-company-a-uuid');
  });

  it('AR2-02: department-scoped actor with relations:admin cannot hold/edit out-of-scope customer relations or reassign customer to out-of-scope / unprivileged user', async () => {
    const db = new MemoryMistDatabase();
    db.departments.push(
      { id: 'dept-a', companyId: COMPANY_A, parentId: 'company', headId: 'u-mgr-a', status: 'active' },
      { id: 'dept-b', companyId: COMPANY_A, parentId: 'company', headId: null, status: 'active' },
    );
    db.userDepartments.set('u-mgr-a', 'dept-a');
    db.userDepartments.set('u-sales-a', 'dept-a');
    db.userDepartments.set('u-viewer-a', 'dept-a');
    db.userDepartments.set('u-sales-b', 'dept-b');
    db.companyMembers.push(
      { companyId: COMPANY_A, userId: 'u-mgr-a', status: 'active' },
      { companyId: COMPANY_A, userId: 'u-sales-a', status: 'active' },
      { companyId: COMPANY_A, userId: 'u-viewer-a', status: 'active' },
      { companyId: COMPANY_A, userId: 'u-sales-b', status: 'active' },
    );
    const state = makeBaseState();
    const wsId = '11111111-1111-4111-8111-111111111111';
    db.workspaces.set(wsId, { id: wsId, companyId: COMPANY_A, ownerId: 'u-owner', slug: 's', name: 'Co A', revision: 0, state });

    const authority = testAuthority();
    authority.users.set('u-mgr-a', { active: true, permissions: ['relations:read', 'relations:write', 'relations:admin'], roleIds: [`${SYSTEM_ROLE_IDS.MANAGER}@${COMPANY_A}`] });
    authority.users.set('u-sales-a', { active: true, permissions: ['relations:read', 'relations:write'], roleIds: [`${SYSTEM_ROLE_IDS.SALES}@${COMPANY_A}`] });
    authority.users.set('u-sales-b', { active: true, permissions: ['relations:read', 'relations:write'], roleIds: [`${SYSTEM_ROLE_IDS.SALES}@${COMPANY_A}`] });
    authority.users.set('u-viewer-a', { active: true, permissions: ['relations:read'], roleIds: [`${SYSTEM_ROLE_IDS.QC}@${COMPANY_A}`] });

    // Wrap db.$transaction so loadUserWithRoles inside reviewSubject resolves our mock accounts
    const origTx = db.$transaction.bind(db);
    (db as any).$transaction = (fn: (tx: any) => Promise<any>) => origTx(async (tx: any) => {
      const accountMap: Record<string, any> = {
        'u-mgr-a': { id: 'u-mgr-a', displayName: 'Dept A Mgr', status: 'active', deletedAt: null, primaryDeptId: 'dept-a', primaryDepartment: { id: 'dept-a', companyId: COMPANY_A }, roles: [{ roleId: `${SYSTEM_ROLE_IDS.MANAGER}@${COMPANY_A}`, departmentId: 'dept-a', department: { id: 'dept-a', companyId: COMPANY_A }, role: { id: `${SYSTEM_ROLE_IDS.MANAGER}@${COMPANY_A}`, companyId: COMPANY_A, code: SYSTEM_ROLE_IDS.MANAGER, permissions: [{ permission: { scope: 'relations:read' } }, { permission: { scope: 'relations:write' } }, { permission: { scope: 'relations:admin' } }] } }] },
        'u-sales-a': { id: 'u-sales-a', displayName: 'Sales A', status: 'active', deletedAt: null, primaryDeptId: 'dept-a', primaryDepartment: { id: 'dept-a', companyId: COMPANY_A }, roles: [{ roleId: `${SYSTEM_ROLE_IDS.SALES}@${COMPANY_A}`, departmentId: 'dept-a', department: { id: 'dept-a', companyId: COMPANY_A }, role: { id: `${SYSTEM_ROLE_IDS.SALES}@${COMPANY_A}`, companyId: COMPANY_A, code: SYSTEM_ROLE_IDS.SALES, permissions: [{ permission: { scope: 'relations:read' } }, { permission: { scope: 'relations:write' } }] } }] },
        'u-sales-b': { id: 'u-sales-b', displayName: 'Sales B', status: 'active', deletedAt: null, primaryDeptId: 'dept-b', primaryDepartment: { id: 'dept-b', companyId: COMPANY_A }, roles: [{ roleId: `${SYSTEM_ROLE_IDS.SALES}@${COMPANY_A}`, departmentId: 'dept-b', department: { id: 'dept-b', companyId: COMPANY_A }, role: { id: `${SYSTEM_ROLE_IDS.SALES}@${COMPANY_A}`, companyId: COMPANY_A, code: SYSTEM_ROLE_IDS.SALES, permissions: [{ permission: { scope: 'relations:read' } }, { permission: { scope: 'relations:write' } }] } }] },
        'u-viewer-a': { id: 'u-viewer-a', displayName: 'Viewer A', status: 'active', deletedAt: null, primaryDeptId: 'dept-a', primaryDepartment: { id: 'dept-a', companyId: COMPANY_A }, roles: [{ roleId: `${SYSTEM_ROLE_IDS.QC}@${COMPANY_A}`, departmentId: 'dept-a', department: { id: 'dept-a', companyId: COMPANY_A }, role: { id: `${SYSTEM_ROLE_IDS.QC}@${COMPANY_A}`, companyId: COMPANY_A, code: SYSTEM_ROLE_IDS.QC, permissions: [{ permission: { scope: 'relations:read' } }] } }] },
      };
      tx.userAccount.findUnique = async ({ where }: any) => accountMap[where.id] ?? null;
      tx.userAccount.findFirst = async ({ where }: any) => accountMap[where.id] ?? null;
      tx.userPermissionOverrides = { findMany: async () => [] };
      tx.company.findUnique = async () => ({ id: COMPANY_A, status: 'active', name: 'Co A' });
      tx.company.findFirst = async () => ({ id: COMPANY_A, status: 'active', name: 'Co A' });
      tx.companyMember.findUnique = async () => ({ status: 'active', companyId: COMPANY_A, company: { id: COMPANY_A, status: 'active', name: 'Co A' } });
      tx.companyMember.findFirst = async () => ({ status: 'active', companyId: COMPANY_A, company: { id: COMPANY_A, status: 'active', name: 'Co A' } });
      return fn(tx);
    });

    const repo = new MistRepository(db as any, contract, new MistPrivateFiles(tempDir), authority.authorize, () => new Date('2026-10-20T08:00:00Z'));
    const mgrA = mkActor('u-mgr-a', ['relations:read', 'relations:write', 'relations:admin'], { companyId: COMPANY_A, roleIds: [`${SYSTEM_ROLE_IDS.MANAGER}@${COMPANY_A}`], departmentIds: ['dept-a'] });

    // Dept A manager with relations:admin CANNOT hold Dept B's customer relation rel-b
    await expect(repo.execute(mgrA, wsId, {
      requestId: 'req-hold-b',
      expectedRevision: 0,
      command: { type: 'market.relation.hold', payload: { id: 'rel-b', active: true, reason: 'Cross-dept freeze' } },
    } as any)).rejects.toMatchObject({ status: 404 });

    // Dept A manager CANNOT reassign Dept A customer cust-a to Dept B user u-sales-b
    await expect(repo.execute(mgrA, wsId, {
      requestId: 'req-reassign-b',
      expectedRevision: 0,
      command: { type: 'market.customer.update', payload: { id: 'cust-a', patch: { ownerId: 'u-sales-b' } } },
    } as any)).rejects.toMatchObject({ status: 403 });

    // Dept A manager CANNOT reassign cust-a to Dept A member lacking relations:write
    await expect(repo.execute(mgrA, wsId, {
      requestId: 'req-reassign-viewer',
      expectedRevision: 0,
      command: { type: 'market.customer.update', payload: { id: 'cust-a', patch: { ownerId: 'u-viewer-a' } } },
    } as any)).rejects.toMatchObject({ status: 422 });
  });

  it('AR2-03: maskReviewTextForActor masks procurement-amendment: and bare-UUID quotation escalation notifications', () => {
    const state = makeBaseState();
    state.market.quotations.push({
      id: 'qt-1', code: 'QT-26-001', customerId: 'cust-a', currency: 'USD', season: 'AW26', validUntil: '2026-12-31',
      deliveryTerms: 'FOB', paymentTerms: 'TT', status: 'Draft', lines: [], total: '1000', deliveryEvidence: '', responseEvidence: '',
      approval: { id: 'uuid-quote-approval-1', status: 'pending', requestedAt: '2026-10-20T08:00:00Z', requestedBy: 'Sales A', requesterId: 'u-sales-a', reviewerIds: ['u-mgr-a'], reason: '' },
      approvalHistory: [], createdAt: '2026-10-20T08:00:00Z', updatedAt: '2026-10-20T08:00:00Z',
    } as any);
    state.notifications.push(
      {
        id: 'notif-amend', category: 'approval', title: '审批提级', detail: '采购合同单价 98.50 USD，总价 98500 USD',
        at: '2026-10-20T08:00:00Z', read: false, recipientIds: ['u-sales-a'],
        target: { view: 'approvals', id: 'procurement-amendment:amd-1' },
      } as any,
      {
        id: 'notif-qt', category: 'approval', title: '报价审批提级', detail: '参考成本 12.40 USD，毛利率 14.5%',
        at: '2026-10-20T08:00:00Z', read: false, recipientIds: ['u-sales-a'],
        target: { view: 'approvals', id: 'uuid-quote-approval-1' },
      } as any,
    );

    const salesActor = mkActor('u-sales-a', ['orders:read', 'quotations:read'], { companyId: COMPANY_A, roleIds: [`${SYSTEM_ROLE_IDS.SALES}@${COMPANY_A}`], departmentIds: ['dept-a'] });
    const projected = projectState(state, salesActor, () => createMistState(baseCtx(), 'empty'));
    const nAmend = projected.state.notifications.find(n => n.id === 'notif-amend');
    const nQt = projected.state.notifications.find(n => n.id === 'notif-qt');
    expect(nAmend?.detail).not.toContain('98.50');
    expect(nAmend?.detail).not.toContain('98500');
    expect(nQt?.detail).not.toContain('12.40');
    expect(nQt?.detail).not.toContain('14.5%');
  });

  it('AR2-04 & AR2-05: HR team writes fail-closed on empty/company departmentIds, block self-leader promotion, and GET /teams/:id/grants enforces membership/scope', async () => {
    const auth = createAuthService();
    const emptyDeptWriter = auth.signToken({ userId: 'u-scoped-empty', roles: [], permissions: ['hr:read', 'hr:write'], departmentIds: [], companyId: COMPANY_A });
    const companySentinelWriter = auth.signToken({ userId: 'u-sentinel', roles: [], permissions: ['hr:read', 'hr:write'], departmentIds: ['company'], companyId: COMPANY_A });
    const deptAWriter = auth.signToken({ userId: 'u-dept-a', roles: [], permissions: ['hr:read', 'hr:write'], departmentIds: ['dept-a'], companyId: COMPANY_A });
    const salesRelWriter = auth.signToken({ userId: 'u-outsider', roles: [], permissions: ['hr:read', 'relations:write'], departmentIds: ['dept-b'], companyId: COMPANY_A });
    const teamMemberToken = auth.signToken({ userId: 'u-member-a', roles: [], permissions: ['hr:read', 'relations:write'], departmentIds: ['dept-a'], companyId: COMPANY_A });

    const prisma: any = {
      department: {
        findUnique: vi.fn().mockResolvedValue({ id: 'dept-a', parentId: 'company', status: 'active', companyId: COMPANY_A }),
        findFirst: vi.fn().mockResolvedValue({ id: 'dept-a', parentId: 'company', status: 'active', companyId: COMPANY_A }),
        findMany: vi.fn().mockResolvedValue([{ id: 'dept-a', parentId: 'company' }, { id: 'dept-b', parentId: 'company' }]),
      },
      team: {
        findFirst: vi.fn().mockResolvedValue({ id: 'team-a', departmentId: 'dept-a', leaderId: 'u-lead-a', status: 'active', deletedAt: null, updatedAt: new Date() }),
        create: vi.fn(),
        updateMany: vi.fn().mockResolvedValue({ count: 1 }),
      },
      teamMember: {
        findFirst: vi.fn(({ where }: any) => Promise.resolve(where.userId === 'u-member-a' ? { id: 'tm-1' } : null)),
        updateMany: vi.fn().mockResolvedValue({ count: 1 }),
      },
      teamDataGrant: { findMany: vi.fn().mockResolvedValue([]) },
      userAccount: { findFirst: vi.fn().mockResolvedValue({ id: 'u-dept-a', status: 'active', deletedAt: null }) },
      userRole: { findFirst: vi.fn().mockResolvedValue({ id: 'ur-1', user: { status: 'active', deletedAt: null } }) },
      companyMember: { findFirst: vi.fn().mockResolvedValue({ status: 'active' }) },
      employeeProfile: { findFirst: vi.fn().mockResolvedValue(null) },
      auditLog: { create: vi.fn().mockResolvedValue({ id: 'al-1' }) },
    };
    prisma.$transaction = vi.fn(async (fn: any) => fn(prisma));
    const app = express();
    app.use(express.json());
    app.use('/hr', createHRRouter({ prisma }));

    // Empty departmentIds fails closed across all 5 write routes
    expect((await request(app).post('/hr/teams').set('Authorization', `Bearer ${emptyDeptWriter}`).send({ name: 'T', departmentId: 'dept-a' })).status).toBe(403);
    expect((await request(app).patch('/hr/teams/team-a').set('Authorization', `Bearer ${emptyDeptWriter}`).send({ name: 'T2' })).status).toBe(403);
    expect((await request(app).delete('/hr/teams/team-a').set('Authorization', `Bearer ${emptyDeptWriter}`)).status).toBe(403);
    expect((await request(app).post('/hr/teams/team-a/members').set('Authorization', `Bearer ${emptyDeptWriter}`).send({ userId: 'u-other' })).status).toBe(403);
    expect((await request(app).delete('/hr/teams/team-a/members/u-other').set('Authorization', `Bearer ${emptyDeptWriter}`)).status).toBe(403);

    // 'company' sentinel cannot bypass department scoping
    expect((await request(app).post('/hr/teams').set('Authorization', `Bearer ${companySentinelWriter}`).send({ name: 'T', departmentId: 'dept-a' })).status).toBe(403);

    // Non-global writer cannot promote self to leaderId on POST or PATCH
    expect((await request(app).post('/hr/teams').set('Authorization', `Bearer ${deptAWriter}`).send({ name: 'SelfLead', departmentId: 'dept-a', leaderId: 'u-dept-a' })).status).toBe(403);
    expect((await request(app).patch('/hr/teams/team-a').set('Authorization', `Bearer ${deptAWriter}`).send({ leaderId: 'u-dept-a' })).status).toBe(403);

    // AR2-05: outsider with relations:write CANNOT enumerate another department's team grants
    expect((await request(app).get('/hr/teams/team-a/grants').set('Authorization', `Bearer ${salesRelWriter}`)).status).toBe(403);
    // Active team member CAN read own team's grants
    expect((await request(app).get('/hr/teams/team-a/grants').set('Authorization', `Bearer ${teamMemberToken}`)).status).toBe(200);
  });

  it('AR2-06: payable.payment.allocate refuses diverting planId-bound or requestId-approved payments onto a different purchase contract', () => {
    const state = makeBaseState();
    const ctx = baseCtx();
    state.fulfillment.purchases.push(
      { id: 'po-1', code: 'PO-26-001', orderId: 'ord-1', lineId: 'line-1', supplierId: 'sup-1', supplier: 'Mill One', currency: 'USD', quantity: 100, unit: '米', price: 10, amount: 1000, received: 100, state: 'approved', createdAt: ctx.now } as any,
      { id: 'po-2', code: 'PO-26-002', orderId: 'ord-2', lineId: 'line-2', supplierId: 'sup-1', supplier: 'Mill One', currency: 'USD', quantity: 100, unit: '米', price: 10, amount: 1000, received: 100, state: 'approved', createdAt: ctx.now } as any,
    );
    state.payables = {
      bills: [
        { id: 'bill-po1', code: 'APB-1', supplierId: 'sup-1', supplier: 'Mill One', invoiceNo: 'INV-1', invoiceDate: '2026-10-10', currency: 'USD', amount: 500, taxAmount: 0, due: '2026-11-10', dueBasis: '月结', state: 'open', lines: [{ purchaseId: 'po-1', purchaseCode: 'PO-26-001', amount: 500 }], fileIds: [], createdAt: ctx.now, actor: 'Owner' } as any,
        { id: 'bill-po2', code: 'APB-2', supplierId: 'sup-1', supplier: 'Mill One', invoiceNo: 'INV-2', invoiceDate: '2026-10-10', currency: 'USD', amount: 500, taxAmount: 0, due: '2026-11-10', dueBasis: '月结', state: 'open', lines: [{ purchaseId: 'po-2', purchaseCode: 'PO-26-002', amount: 500 }], fileIds: [], createdAt: ctx.now, actor: 'Owner' } as any,
      ],
      plans: [
        { id: 'plan-po1', code: 'PPL-1', purchaseId: 'po-1', purchaseCode: 'PO-26-001', supplierId: 'sup-1', supplier: 'Mill One', currency: 'USD', amount: 500, stage: 'progress', trigger: '交货', basis: '合同', state: 'active', createdAt: ctx.now, actor: 'Owner' } as any,
      ],
      requests: [
        { id: 'req-po1', code: 'PRQ-1', purpose: 'bill', supplierId: 'sup-1', supplier: 'Mill One', currency: 'USD', amount: 500, lines: [{ billId: 'bill-po1', billCode: 'APB-1', invoiceNo: 'INV-1', amount: 500 }], state: 'paid', reason: '付 PO-1', fileIds: [], requesterId: 'u-owner', requester: 'Owner', submittedAt: ctx.now, reviewerIds: ['u-mgr-a'], snapshot: [], paymentHistory: ['spay-req'] } as any,
      ],
      payments: [
        { id: 'spay-plan', paymentId: 'pv-1', code: 'PAY-1', supplierId: 'sup-1', supplier: 'Mill One', date: '2026-10-15', amount: 500, currency: 'USD', reference: 'REF-1', fileIds: [], note: '', createdAt: ctx.now, actor: 'Owner', purpose: 'bill', planId: 'plan-po1' } as any,
        { id: 'spay-req', paymentId: 'pv-2', code: 'PAY-2', supplierId: 'sup-1', supplier: 'Mill One', date: '2026-10-15', amount: 500, currency: 'USD', reference: 'REF-2', fileIds: [], note: '', createdAt: ctx.now, actor: 'Owner', purpose: 'bill', requestId: 'req-po1' } as any,
      ],
      allocations: [],
      settlements: [],
      deductions: [],
      prepaymentMoves: [],
    } as any;

    // Plan-bound payment cannot allocate onto bill of PO-2
    expect(() => applyPayablesCommand(state, { type: 'payable.payment.allocate', payload: { supplierPaymentId: 'spay-plan', allocations: [{ billId: 'bill-po2', amount: 500 }] } }, ctx)).toThrow('须全部属于合同 PO-26-001');
    // Request-approved payment cannot allocate onto bill of PO-2
    expect(() => applyPayablesCommand(state, { type: 'payable.payment.allocate', payload: { supplierPaymentId: 'spay-req', allocations: [{ billId: 'bill-po2', amount: 500 }] } }, ctx)).toThrow('不能改配到其他采购合同');
    // Same-contract bill allocation still succeeds
    expect(applyPayablesCommand(state, { type: 'payable.payment.allocate', payload: { supplierPaymentId: 'spay-req', allocations: [{ billId: 'bill-po1', amount: 500 }] } }, ctx).applied).toBe(1);
  });

  it('AR2-07: POST /admin/users reactivation closes active teamMember rows scoped to companyId', async () => {
    const auth = createAuthService();
    const adminTok = auth.signToken({ userId: 'u-admin', roles: ['owner'], permissions: ['users:admin', 'users:write'], departmentIds: [], companyId: COMPANY_A });
    const teamMemberUpdateMany = vi.fn().mockResolvedValue({ count: 1 });
    const prisma: any = {
      company: { findUnique: vi.fn().mockResolvedValue({ id: COMPANY_A, settings: {} }), findUniqueOrThrow: vi.fn().mockResolvedValue({ id: COMPANY_A, settings: {} }) },
      department: { findFirst: vi.fn().mockResolvedValue({ id: 'dept-a', parentId: 'company', companyId: COMPANY_A, status: 'active' }), updateMany: vi.fn().mockResolvedValue({ count: 0 }) },
      role: {
        findFirst: vi.fn().mockResolvedValue({ id: 'r-sales', code: SYSTEM_ROLE_IDS.SALES, companyId: COMPANY_A, name: 'Sales' }),
        findUnique: vi.fn().mockResolvedValue({ id: 'r-sales', code: SYSTEM_ROLE_IDS.SALES, companyId: COMPANY_A, name: 'Sales' }),
        findMany: vi.fn().mockResolvedValue([{ id: 'r-sales', code: SYSTEM_ROLE_IDS.SALES, companyId: COMPANY_A, name: 'Sales' }]),
      },
      userAccount: {
        findUnique: vi.fn().mockResolvedValue({ id: 'u-old', email: 'old@example.com', status: 'disabled', deletedAt: null, metadata: {}, companyMembers: [{ companyId: COMPANY_A, status: 'suspended' }] }),
        findFirst: vi.fn().mockResolvedValue({ id: 'u-old', email: 'old@example.com', status: 'disabled', deletedAt: null, metadata: {}, companyMembers: [{ companyId: COMPANY_A, status: 'suspended' }] }),
        update: vi.fn().mockResolvedValue({ id: 'u-old', email: 'old@example.com', displayName: 'Reactivated', status: 'active' }),
      },
      userRole: { findMany: vi.fn().mockResolvedValue([]), deleteMany: vi.fn().mockResolvedValue({ count: 0 }), create: vi.fn().mockResolvedValue({}) },
      team: { updateMany: vi.fn().mockResolvedValue({ count: 0 }) },
      teamMember: { updateMany: teamMemberUpdateMany },
      orderApprovalAuthority: { updateMany: vi.fn().mockResolvedValue({ count: 0 }) },
      userPermissionOverrides: { updateMany: vi.fn().mockResolvedValue({ count: 0 }) },
      userVerificationCode: { deleteMany: vi.fn().mockResolvedValue({ count: 0 }) },
      companyMember: { upsert: vi.fn().mockResolvedValue({}), findMany: vi.fn().mockResolvedValue([{ companyId: COMPANY_A, status: 'suspended' }]) },
      auditLog: { create: vi.fn().mockResolvedValue({}) },
    };
    prisma.$transaction = vi.fn(async (fn: any) => fn(prisma));
    const app = express();
    app.use(express.json());
    app.use('/admin', createAdminRouter({ prisma, authService: auth }));

    const res = await request(app)
      .post('/admin/users')
      .set('Authorization', `Bearer ${adminTok}`)
      .send({ displayName: 'Reactivated', email: 'old@example.com', password: 'StrongPass123!', departmentId: 'dept-a', roles: ['r-sales'], deliveryMode: 'password' });

    expect(res.status).toBe(200);
    expect(res.body.reactivated).toBe(true);
    expect(teamMemberUpdateMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ userId: 'u-old', leftAt: null, team: { department: { companyId: COMPANY_A } } }),
    }));
  });

  it('AR2-08/09/16: stale expectedRevision returns 409 on order.split, order.merge, market.import, order.create, finance.fx.lock, and seal.save', async () => {
    const db = new MemoryMistDatabase();
    const state = makeBaseState();
    const wsId = '22222222-2222-4222-8222-222222222222';
    db.workspaces.set(wsId, { id: wsId, companyId: null, ownerId: 'u-owner', slug: 's', name: 'Local', revision: 1, state });
    // Simulate a revision marker touching customer cust-a, periodCloses, and seals at rev 0 -> 1
    await db.mistCommandReceipt.create({
      data: {
        id: 'rev-marker-1',
        workspaceId: wsId,
        requestId: 'mist-revision:1',
        actorId: 'u-owner',
        inputHash: 'rev',
        expectedRevision: 0,
        result: {
          previous: 0,
          revision: 1,
          keys: [
            ['k:customers', 'i:cust-a'],
            ['k:periodCloses'],
            ['k:seals'],
          ],
        },
      },
    });
    const auth = testAuthority();
    auth.users.set('u-owner', { active: true, permissions: ['*'] });
    const repo = new MistRepository(db as any, contract, new MistPrivateFiles(tempDir), auth.authorize, () => new Date('2026-10-20T08:00:00Z'));
    const owner = mkActor('u-owner', ['*'], { roles: ['owner'] });

    // NON_REBASABLE_COMMAND rejects stale rev 0 immediately with 409
    for (const [reqId, command] of [
      ['stale-split', { type: 'order.split', payload: { orderId: 'ord-2', lineIds: ['line-2'], reason: 'split' } }],
      ['stale-merge', { type: 'order.merge', payload: { orderId: 'ord-2', sourceOrderId: 'ord-1', reason: 'merge' } }],
      ['stale-import', { type: 'market.import', payload: { kind: 'customer', rows: [{ code: 'CX', name: 'New' }] } }],
    ] as const) {
      await expect(repo.execute(owner, wsId, { requestId: reqId, expectedRevision: 0, command } as any)).rejects.toMatchObject({ status: 409 });
    }

    // erpReadKeys rejects stale rev 0 when overlapping keys changed in rev 1
    await expect(repo.execute(owner, wsId, {
      requestId: 'stale-order-create',
      expectedRevision: 0,
      command: {
        type: 'order.create',
        payload: {
          type: 'fabric', customerId: 'cust-a', season: 'AW26', currency: 'USD', due: '2026-12-30', ownerId: 'u-owner',
          governance: { kind: 'external', poNumber: 'PO-9', paymentMethod: 'TT', paymentNote: 'TT', depositPercent: 0, preShipmentPercent: 0, incoterm: 'FOB', deliveryPlace: 'Shanghai', overPercent: 5, shortPercent: 5, confirmationFileIds: ['file-po-1'] },
          lines: [{ style: 'S-9', name: 'Fabric 9', qty: 100, unit: '米', price: 10 }],
        },
      },
    } as any)).rejects.toMatchObject({ status: 409 });

    await expect(repo.execute(owner, wsId, {
      requestId: 'stale-fx-lock',
      expectedRevision: 0,
      command: { type: 'finance.fx.lock', payload: { date: '2026-10-18', bankName: 'BOC', currency: 'USD', localCurrency: 'CNY', amount: 1000, rate: '7.10', settleBy: '2026-12-31', ref: 'FX-STALE' } },
    } as any)).rejects.toMatchObject({ status: 409 });

    await expect(repo.execute(owner, wsId, {
      requestId: 'stale-seal-save',
      expectedRevision: 0,
      command: { type: 'seal.save', payload: { name: 'Company Seal', kind: 'company', fileId: 'file-png-1', userIds: ['u-owner'] } },
    } as any)).rejects.toMatchObject({ status: 409 });
  });

  it('AR2-15: maskCommandOutputResult strips BOM cost, quotation costing, and masks supplier bank account/SWIFT for unprivileged & agent actors', () => {
    const salesActor = mkActor('u-sales-a', ['orders:read', 'quotations:read'], { companyId: COMPANY_A });
    const agentActor = mkActor('u-owner', ['*'], { companyId: COMPANY_A, roles: ['owner'], actorKind: 'agent' });

    const bomOut = maskCommandOutputResult(salesActor, 'platform.bom.save', { id: 'bom-1', unitCost: 12.5, labor: 5, overhead: 3, total: 20.5 }) as Record<string, unknown>;
    expect(bomOut).toEqual({ id: 'bom-1' });

    const quoteOut = maskCommandOutputResult(salesActor, 'market.quotation.save', { id: 'qt-1', cost: 8.5, marginFloor: 20, marginPercent: 25 }) as Record<string, unknown>;
    expect(quoteOut).toEqual({ id: 'qt-1' });

    const bankOut = maskCommandOutputResult(agentActor, 'payable.payment.register', { id: 'pay-1', accountNo: '6222021234567890123', swift: 'BKCHCNBJ110', summary: '付款至 6222021234567890123 SWIFT BKCHCNBJ110' }) as Record<string, unknown>;
    expect(bankOut.id).toBe('pay-1');
    expect(bankOut.swift).toBeUndefined();
    expect(bankOut.accountNo).toBe('****0123');
    expect(String(bankOut.summary)).not.toContain('6222021234567890123');
    expect(String(bankOut.summary)).not.toContain('BKCHCNBJ110');
  });
});
