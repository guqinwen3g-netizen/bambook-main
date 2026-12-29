import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import express from 'express';
import request from 'supertest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import * as contract from '../shared/mistWorkspace';
import { applyMistCommand, createMistState, type MistContext, type MistState } from '../shared/mistWorkspace';
import { scopedTargetViolation, type MistDataScope } from '../shared/mistDataScope';
import { MAX_STOCK_MOVEMENTS } from '../shared/mistStockOperations';
import { projectState } from './access';
import { agentGet } from './agentRead';
import { restrictedSensitiveFiles } from './filePrivacy';
import { createHRRouter } from '../hr/route';
import { createCompanyEmploymentService } from '../hr/companyEmploymentService';
import { createAuthService } from '../auth/service';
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
    claimReviewerId: 'u-reviewer',
    businessReviewerId: 'u-reviewer',
    orderReviewerIds: { garment: ['u-reviewer'], fabric: ['u-reviewer'] },
  }),
  mistQcTransferAuthority: async () => ({ qcAssigneeIds: { garment: [], fabric: [] } }),
}));

const COMPANY_A = '99999999-9999-4999-8999-999999999901';

function baseCtx(overrides?: Partial<MistContext>): MistContext {
  let seq = 0;
  return {
    id: () => `as2-${++seq}`,
    consumeBusinessNumber: (prefix: string) => `${prefix}-2026-${String(++seq).padStart(4, '0')}`,
    now: '2026-10-22T08:00:00Z',
    actorId: 'u-owner',
    actorName: 'Owner',
    members: [
      { id: 'u-owner', name: 'Owner', active: true, groups: ['fabric', 'garment'] },
      { id: 'u-sales-a', name: 'Sales A', active: true, groups: ['fabric'] },
      { id: 'u-sales-b', name: 'Sales B', active: true, groups: ['fabric'] },
      { id: 'u-reviewer', name: 'Reviewer', active: true, groups: ['fabric', 'garment'] },
    ],
    ...overrides,
  };
}

function makeBaseState(): MistState {
  const ctx = baseCtx();
  const state = createMistState(ctx, 'empty');
  state.settings.businessClock = { mode: 'fixed', at: '2026-10-22T08:00:00Z', timezone: 'Asia/Shanghai' };
  state.customers.push({
    id: 'cust-a', name: 'Nordic Co', code: 'NC', country: 'SE', city: 'Stockholm', industry: 'Apparel',
    owner: 'Sales A', ownerId: 'u-sales-a', grade: 'A', currency: 'USD', terms: 'TT 30', incoterm: 'FOB',
    categories: '面料', creditLimit: 100000, since: '2026-01-01',
  });
  state.market.suppliers.push({
    id: 'sup-1', code: 'SUP-01', name: 'Mill One', type: '面料工厂', country: 'CN', address: 'Zone 1',
    capabilities: '织造', capacity: 5000, capacityUnit: '米', leadDays: 14, status: 'active',
    contacts: [{ id: 'sc-1', name: 'Mill Contact', role: 'Sales', email: 'mill@example.invalid', phone: '13800001111', primary: true }],
    fileIds: ['file-sup-archive'],
    certificates: [{ id: 'cert-1', name: 'OEKO', number: 'C1', issuer: 'Org', validUntil: '2027-12-31', fileIds: ['file-sup-cert'], updatedAt: ctx.now }],
    note: '', createdAt: ctx.now, updatedAt: ctx.now,
    bankAccounts: [
      {
        id: 'sba-1', currency: 'USD', bankName: 'BOC', accountName: 'Mill One Co',
        accountNo: '6222021234567890123', swift: 'BKCHCNBJ110',
        verification: '电话回拨 13800009999 与王经理核实盖章变更函',
        addedAt: ctx.now, addedBy: 'Owner', state: 'active',
      },
      {
        id: 'sba-old', currency: 'USD', bankName: 'ICBC', accountName: 'Mill One Co',
        accountNo: '6222029999999990001', swift: 'ICBKCNBJ110',
        verification: '旧回签函核实',
        addedAt: ctx.now, addedBy: 'Owner', state: 'disabled',
        disabledAt: ctx.now, disabledBy: 'Owner', disableReason: '原账户因涉诉冻结停用',
      },
    ],
  } as any);
  state.market.relations.push(
    {
      id: 'rel-cust', category: 'Customer', customerId: 'cust-a', supplierId: '', name: 'Nordic Co',
      country: 'SE', address: 'Stockholm', aliases: ['Nordic'], status: 'active',
      contacts: [], fileIds: ['file-cust-doc'], note: '', createdAt: ctx.now, updatedAt: ctx.now,
    } as any,
    {
      id: 'rel-sup', category: 'Supplier', customerId: '', supplierId: 'sup-1', name: 'Mill One',
      country: 'CN', address: 'Zone 1', aliases: ['Mill Alias'], status: 'active',
      contacts: [{ id: 'sc-1', name: 'Mill Contact', role: 'Sales', email: 'mill@example.invalid', phone: '13800001111', primary: true }],
      fileIds: ['file-sup-rel'],
      screenings: [{ id: 'scr-sup', kind: 'annual', result: 'clear', basis: 'Supplier screening', screenedOn: '2026-10-01', nextReview: '2027-10-01', fileIds: ['file-sup-scr'], at: ctx.now, actor: 'Owner' }],
      note: 'Supplier private note', createdAt: ctx.now, updatedAt: ctx.now,
    } as any,
  );
  state.files.push(
    { id: 'file-cust-doc', name: 'cust.pdf', mimeType: 'application/pdf', size: 100, uploadedAt: ctx.now, uploadedBy: 'u-owner', sha256: 'a'.repeat(64) } as any,
    { id: 'file-sup-archive', name: 'sup.pdf', mimeType: 'application/pdf', size: 101, uploadedAt: ctx.now, uploadedBy: 'u-owner', sha256: 'b'.repeat(64) } as any,
    { id: 'file-sup-cert', name: 'cert.pdf', mimeType: 'application/pdf', size: 102, uploadedAt: ctx.now, uploadedBy: 'u-owner', sha256: 'c'.repeat(64) } as any,
    { id: 'file-sup-rel', name: 'sup-rel.pdf', mimeType: 'application/pdf', size: 103, uploadedAt: ctx.now, uploadedBy: 'u-owner', sha256: 'd'.repeat(64) } as any,
    { id: 'file-sup-scr', name: 'sup-scr.pdf', mimeType: 'application/pdf', size: 104, uploadedAt: ctx.now, uploadedBy: 'u-owner', sha256: 'e'.repeat(64) } as any,
  );
  state.events.push(
    { id: 'ev-sup-bank-1', entityType: 'supplier', entityId: 'sup-1', actor: 'Owner', at: ctx.now, text: '登记收款账户（USD）：Mill One Co · BOC · 尾号 0123；核实：电话回拨 13800009999 与王经理核实盖章变更函', fileIds: [] },
    { id: 'ev-sup-bank-2', entityType: 'supplier', entityId: 'sup-1', actor: 'Owner', at: ctx.now, text: '停用收款账户（USD）：Mill One Co · ICBC · 尾号 0001；原因：原账户因涉诉冻结停用', fileIds: [] },
    { id: 'ev-rel-sup', entityType: 'relation', entityId: 'rel-sup', actor: 'Owner', at: ctx.now, text: '供应商关系维护记录', fileIds: [] },
  );
  return state;
}

describe('Wave AS2 Backend 0-DDL Security, Scope, Privacy, HR & Rebase Guards', () => {
  let root: string;
  let db: MemoryMistDatabase;
  let auth: ReturnType<typeof testAuthority>;
  let repo: MistRepository;

  beforeEach(async () => {
    root = await mkdtemp(path.join(tmpdir(), 'mist-wave-as2-'));
    db = new MemoryMistDatabase();
    auth = testAuthority();
    repo = new MistRepository(db, contract as any, new MistPrivateFiles(root), auth.authorize, () => new Date('2026-10-22T08:00:00Z'));
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await rm(root, { recursive: true, force: true });
  });

  it('AS2-01: department-scoped hr:write cannot create, retire, alter attributes/parentId, or rename other departments', async () => {
    const updatedAt = new Date('2026-10-22T00:00:00.000Z');
    const depts = new Map<string, any>([
      ['dept-a', { id: 'dept-a', name: 'Dept A', companyId: COMPANY_A, parentId: 'root', headId: null, status: 'active', metadata: { businessAttributes: ['fabric_business'] }, updatedAt }],
      ['dept-b', { id: 'dept-b', name: 'Dept B', companyId: COMPANY_A, parentId: 'root', headId: null, status: 'active', metadata: { businessAttributes: ['garment_business'] }, updatedAt }],
    ]);
    const tx: any = {
      department: {
        findMany: vi.fn(async () => [...depts.values()].map(d => ({ id: d.id, parentId: d.parentId }))),
        findUnique: vi.fn(async ({ where }: any) => depts.get(where.id) ?? null),
        findFirst: vi.fn(async () => null),
        updateMany: vi.fn(async ({ where, data }: any) => {
          const cur = depts.get(where.id);
          if (!cur) return { count: 0 };
          Object.assign(cur, data);
          return { count: 1 };
        }),
        findUniqueOrThrow: vi.fn(async ({ where }: any) => depts.get(where.id)),
      },
      auditLog: { create: vi.fn(async () => ({})) },
    };
    const prisma: any = {
      department: tx.department,
      $transaction: vi.fn(async (fn: any) => fn(tx)),
    };
    const app = express();
    app.use(express.json());
    app.use('/hr', createHRRouter({ prisma, requireAuth: true }));

    const authSvc = createAuthService();
    const scopedHrToken = authSvc.signToken({
      userId: 'u-hr-dept-a',
      companyId: COMPANY_A,
      roles: [],
      roleIds: [],
      departmentIds: ['dept-a'],
      permissions: ['hr:read', 'hr:write'],
    });

    // 1. Create department blocked -> 403
    const createRes = await request(app).post('/hr/departments').set('Authorization', `Bearer ${scopedHrToken}`).send({ name: 'Rogue Dept', parentId: 'root' });
    expect(createRes.status).toBe(403);

    // 2. Retire another department blocked -> 403
    const retireRes = await request(app).post('/hr/departments/dept-b/retire').set('Authorization', `Bearer ${scopedHrToken}`).send({ targetDepartmentId: 'dept-a' });
    expect(retireRes.status).toBe(403);

    // 3. Alter businessAttributes even on own department blocked -> 403
    const attrRes = await request(app).patch('/hr/departments/dept-a').set('Authorization', `Bearer ${scopedHrToken}`).send({ name: 'Dept A', businessAttributes: ['garment_business'], expectedUpdatedAt: updatedAt.toISOString() });
    expect(attrRes.status).toBe(403);

    // 4. Rename foreign department blocked inside transaction -> 403
    const foreignRename = await request(app).patch('/hr/departments/dept-b').set('Authorization', `Bearer ${scopedHrToken}`).send({ name: 'Hijacked B', expectedUpdatedAt: updatedAt.toISOString() });
    expect(foreignRename.status).toBe(403);
    expect(depts.get('dept-b').name).toBe('Dept B');

    // 5. Renaming own managed department without attribute/parent/head change succeeds -> 200
    const ownRename = await request(app).patch('/hr/departments/dept-a').set('Authorization', `Bearer ${scopedHrToken}`).send({ name: 'Dept A Renamed', expectedUpdatedAt: updatedAt.toISOString() });
    expect(ownRename.status).toBe(200);
    expect(depts.get('dept-a').name).toBe('Dept A Renamed');
  });

  it('AS2-02: reviewReceipt rejects non-review command receipts, rejects non-member legacy workspaces, and masks sensitive output', async () => {
    const owner = testActor('u-owner');
    const exMember = { ...testActor('u-ex'), roles: [] };
    auth.users.set('u-owner', { active: true, permissions: ['*'] });
    auth.users.set('u-ex', { active: true, permissions: ['orders:read'] });
    const ws = await repo.create(owner, { name: 'Legacy Space' }, false);

    // Non-review command receipt must return 404 from reviewReceipt
    db.receipts.set(`${ws.id}:req-normal`, {
      id: 'rec-1',
      workspaceId: ws.id,
      requestId: 'req-normal',
      actorId: 'u-owner',
      inputHash: 'h1',
      expectedRevision: 0,
      result: { revision: 1, result: { id: 'ord-1', markupPercent: 35 } },
    });
    await expect(repo.reviewReceipt(owner, ws.id, 'req-normal')).rejects.toMatchObject({ status: 404 });

    // Review receipt for removed member on legacy workspace must return 404
    db.receipts.set(`${ws.id}:req-ex-review`, {
      id: 'rec-2',
      workspaceId: ws.id,
      requestId: 'req-ex-review',
      actorId: 'u-ex',
      inputHash: 'h2',
      expectedRevision: 0,
      result: { revision: 1, result: { reviewId: 'payment:req-1', swift: 'BKCHCNBJ110', accountNo: '6222021234567890123' } },
    });
    await expect(repo.reviewReceipt(exMember, ws.id, 'req-ex-review')).rejects.toMatchObject({ status: 404 });

    // Demoted member (still workspace member, lost bank & profit scopes) gets masked receipt output
    const storedWs = db.workspaces.get(ws.id);
    storedWs.state.memberIds = ['u-ex'];
    const masked = await repo.reviewReceipt(exMember, ws.id, 'req-ex-review');
    expect((masked.result as any).swift).toBeUndefined();
    expect((masked.result as any).accountNo).toBe('****0123');
    expect((masked.result as any).reviewId).toBe('payment:req-1');
  });

  it('AS2-03: hides supplier relations/files without suppliers:read and blocks supplier relation writes without suppliers:write', () => {
    const state = makeBaseState();
    const ctxWithSupplier = baseCtx({ can: (scope: string) => scope === 'relations:write' || scope === 'suppliers:write' });
    // Link supplier to customer relation to create a dual-identity relation, plus add a second pure supplier relation
    const linked = applyMistCommand(structuredClone(state), {
      type: 'market.relation.linkSupplier',
      payload: { id: 'rel-cust', supplierId: 'sup-1' },
    }, ctxWithSupplier).state;
    // Also add an independent supplier relation
    linked.market.relations.push({
      id: 'rel-sup-2', category: 'Supplier', customerId: '', supplierId: 'sup-2', name: 'Mill Two',
      country: 'CN', address: 'Zone 2', aliases: [], status: 'active', contacts: [],
      fileIds: ['file-sup-rel'], note: '', createdAt: ctxWithSupplier.now, updatedAt: ctxWithSupplier.now,
    } as any);

    const noSupplierActor = mkActor('u-crm', ['relations:read', 'relations:write']);
    const projected = projectState(linked, noSupplierActor, () => createMistState(baseCtx(), 'empty'));

    // Pure supplier relation hidden
    expect(projected.state.market.relations.some(r => r.id === 'rel-sup-2')).toBe(false);
    // Dual-identity relation keeps customer identity but strips supplier identity, supplier files, supplier screenings & source snapshot
    const dual = projected.state.market.relations.find(r => r.id === 'rel-cust')!;
    expect(dual).toBeDefined();
    expect(dual.supplierId).toBe('');
    expect(dual.supplierRelationSource).toBeUndefined();
    expect(dual.mergedRelationIds).toBeUndefined();
    expect(dual.fileIds).toEqual(['file-cust-doc']);
    expect((dual.screenings || []).some(s => s.id === 'scr-sup')).toBe(false);
    // Supplier-side relation link event stripped
    expect(projected.state.events.some(e => e.entityType === 'relation' && e.text.includes('关联供应商身份'))).toBe(false);
    // File privacy blocks supplier archive/cert/relation/screening files without suppliers:read
    const deniedFiles = restrictedSensitiveFiles(linked, noSupplierActor);
    expect(deniedFiles.has('file-sup-archive')).toBe(true);
    expect(deniedFiles.has('file-sup-cert')).toBe(true);
    expect(deniedFiles.has('file-sup-rel')).toBe(true);
    expect(deniedFiles.has('file-sup-scr')).toBe(true);
    expect(deniedFiles.has('file-cust-doc')).toBe(false);

    // Without suppliers:write, all supplier-touching relation commands fail with 403
    const ctxNoSupplierWrite = baseCtx({ can: (scope: string) => scope === 'relations:write' });
    expect(() => applyMistCommand(structuredClone(state), { type: 'market.relation.status', payload: { id: 'rel-sup', status: 'archived' } }, ctxNoSupplierWrite)).toThrow(/供应商编辑权限/);
    expect(() => applyMistCommand(structuredClone(state), { type: 'market.relation.hold', payload: { id: 'rel-sup', frozen: true, reason: 'freeze' } }, ctxNoSupplierWrite)).toThrow(/供应商编辑权限/);
    expect(() => applyMistCommand(structuredClone(state), { type: 'market.relation.screening', payload: { id: 'rel-sup', kind: 'annual', result: 'clear', basis: 'ok', screenedOn: '2026-10-01', nextReview: '2027-10-01', fileIds: [] } }, ctxNoSupplierWrite)).toThrow(/供应商编辑权限/);
    expect(() => applyMistCommand(structuredClone(state), { type: 'market.relation.linkSupplier', payload: { id: 'rel-cust', supplierId: 'sup-1' } }, ctxNoSupplierWrite)).toThrow(/供应商编辑权限/);
    expect(() => applyMistCommand(structuredClone(state), { type: 'market.relation.linkCustomer', payload: { id: 'rel-sup', customerId: 'cust-a' } }, ctxNoSupplierWrite)).toThrow(/供应商编辑权限/);
    expect(() => applyMistCommand(structuredClone(linked), { type: 'market.relation.unlinkSupplier', payload: { id: 'rel-cust', reason: 'split' } }, ctxNoSupplierWrite)).toThrow(/供应商编辑权限/);
    expect(() => applyMistCommand(structuredClone(state), { type: 'market.attachment.set', payload: { kind: 'relation', id: 'rel-sup', fileIds: [] } }, ctxNoSupplierWrite)).toThrow(/供应商编辑权限/);
    expect(() => applyMistCommand(structuredClone(state), { type: 'market.relation.save', payload: { id: 'rel-sup', input: { name: 'X', category: 'Supplier', customerId: '', supplierId: 'sup-1', country: 'CN', address: '', aliases: [], fileIds: [], note: '' } } }, ctxNoSupplierWrite)).toThrow(/供应商编辑权限/);
  });

  it('AS2-04: strips supplier bank verification, disableReason and supplier bank event tails when !supplierBankVisible or Agent', () => {
    const state = makeBaseState();
    const salesActor = mkActor('u-sales', ['suppliers:read']);
    const projected = projectState(state, salesActor, () => createMistState(baseCtx(), 'empty')).state;
    const banks = projected.market.suppliers[0].bankAccounts!;
    expect(banks[0].accountNo).toBe('****0123');
    expect(banks[0].swift).toBeUndefined();
    expect(banks[0].verification).toBe('');
    expect(banks[1].disableReason).toBeUndefined();

    // Supplier bank events must strip verification/disableReason tails
    const bankEv1 = projected.events.find(e => e.id === 'ev-sup-bank-1')!;
    const bankEv2 = projected.events.find(e => e.id === 'ev-sup-bank-2')!;
    expect(bankEv1.text).not.toContain('13800009999');
    expect(bankEv1.text).not.toContain('核实');
    expect(bankEv2.text).not.toContain('涉诉冻结');
    expect(bankEv2.text).not.toContain('原因');

    // Agent read record also strips verification & disableReason even if actor holds vouchers:read
    const agentActor = mkActor('u-agent', ['suppliers:read', 'vouchers:read'], { actorKind: 'agent' });
    const agentSup = agentGet(state, agentActor, 'supplier', 'sup-1').data as any;
    expect(agentSup.bankAccounts[0].verification).toBeUndefined();
    expect(agentSup.bankAccounts[1].disableReason).toBeUndefined();
    expect(agentSup.bankAccounts[0].accountNo).toBe('****0123');
  });

  it('AS2-05: department-scoped hr:write only lists/previews/saves team scopes within managed departments', async () => {
    const owner = { ...testActor('u-owner'), companyId: COMPANY_A };
    const deptAHr = mkActor('u-hr-a', ['hr:write', 'orders:read'], { companyId: COMPANY_A, departmentIds: ['dept-a'] });
    auth.users.set('u-owner', { active: true, permissions: ['*'] });
    auth.users.set('u-hr-a', { active: true, permissions: ['hr:write', 'orders:read'], roleIds: ['role-sales'] });
    db.companyMembers.push(
      { companyId: COMPANY_A, userId: 'u-owner', status: 'active' },
      { companyId: COMPANY_A, userId: 'u-hr-a', status: 'active' },
    );
    db.departments.push(
      { id: 'dept-a', companyId: COMPANY_A, parentId: null, headId: 'u-hr-a', status: 'active' },
      { id: 'dept-b', companyId: COMPANY_A, parentId: null, headId: null, status: 'active' },
    );
    db.teams.push(
      { id: 'team-a', name: 'Dept A Team', companyId: COMPANY_A, departmentId: 'dept-a' },
      { id: 'team-b', name: 'Dept B Team', companyId: COMPANY_A, departmentId: 'dept-b' },
    );

    const ws = await repo.create(owner, { name: 'Company A' }, true);
    const listed = await repo.teamScopes(deptAHr, ws.id);
    expect(listed.teams.map(t => t.id)).toEqual(['team-a']);

    await expect(repo.previewTeamScope(deptAHr, ws.id, { teamId: 'team-b', conditions: [], picks: [], exclusions: [] }))
      .rejects.toMatchObject({ status: 403 });

    await expect(repo.execute(deptAHr, ws.id, {
      requestId: 'ts-cross-dept',
      expectedRevision: ws.revision,
      command: { type: 'teamScope.save', payload: { teamId: 'team-b', conditions: [], picks: [], exclusions: [] } } as any,
    })).rejects.toMatchObject({ status: 403 });
  });

  it('AS2-06: HR Suspend clears active teamMember rows so later Resume does not revive old team scopes', async () => {
    const teamMemberUpdates: any[] = [];
    const tx: any = {
      $queryRaw: vi.fn(async () => []),
      company: { findUnique: vi.fn(async () => ({ id: COMPANY_A, status: 'active', seatLimit: null, settings: {} })) },
      companyMember: {
        findUnique: vi.fn(async ({ where }: any) => {
          const uid = where?.companyId_userId?.userId;
          if (uid === 'u-admin') {
            return { companyId: COMPANY_A, userId: 'u-admin', status: 'active', user: { id: 'u-admin', status: 'active', deletedAt: null, primaryDeptId: 'dept-a', metadata: {}, roles: [{ roleId: 'role-super-admin', departmentId: null, role: { id: 'role-super-admin', code: 'role-super-admin' } }] } };
          }
          return { companyId: COMPANY_A, userId: 'u-emp', status: 'active', user: { id: 'u-emp', status: 'active', deletedAt: null, primaryDeptId: 'dept-a', metadata: {}, roles: [{ roleId: 'role-sales', departmentId: 'dept-a', role: { id: 'role-sales', code: 'role-sales' } }] } };
        }),
        update: vi.fn(async () => ({})),
      },
      employeeProfile: {
        findUnique: vi.fn(async () => ({ id: 'ep-1', companyId: COMPANY_A, userId: 'u-emp', departmentId: 'dept-a', positionId: null, hireDate: '2026-01-01', employmentStatus: 'Regular', deletedAt: null })),
        update: vi.fn(async () => ({})),
      },
      userAccount: { update: vi.fn(async () => ({})) },
      teamMember: {
        updateMany: vi.fn(async (arg: any) => { teamMemberUpdates.push(arg); return { count: 1 }; }),
      },
      team: { updateMany: vi.fn(async () => ({ count: 0 })) },
      department: { updateMany: vi.fn(async () => ({ count: 0 })) },
      employmentEvent: {
        findFirst: vi.fn(async () => null),
        create: vi.fn(async ({ data }: any) => data),
      },
      auditLog: { create: vi.fn(async () => ({})) },
    };
    const prisma: any = { $transaction: vi.fn(async (fn: any) => fn(tx)) };
    const svc = createCompanyEmploymentService(prisma, COMPANY_A, 'u-admin', { canAssignJobs: true });
    const res = await svc.recordEmploymentEvent('u-admin', {
      userId: 'u-emp',
      type: 'Suspend',
      effectiveDate: '2026-10-22',
      reason: '停职调查',
    } as any);
    expect(res.leftTeams).toBe(1);
    expect(teamMemberUpdates.some(u => u.where?.userId === 'u-emp' && u.where?.leftAt === null && u.data?.leftAt instanceof Date)).toBe(true);
  });

  it('AS2-07/08/09/10/11/14: stale rebase returns 409 REVISION_CONFLICT on NON_REBASABLE & newly covered erpReadKeys commands', async () => {
    const owner = testActor('u-owner');
    auth.users.set('u-owner', { active: true, permissions: ['*'] });
    const ws = await repo.create(owner, { name: 'Rebase Co' }, false);
    const stored = db.workspaces.get(ws.id);
    const seed = makeBaseState();
    seed.fulfillment.warehouses.push({ id: 'wh-1', code: 'WH1', name: 'Main WH', address: 'A', custodian: 'company', active: true, createdAt: '2026-10-01T00:00:00Z' } as any);
    seed.fulfillment.qcTasks.push({
      id: 'qc-inc-1', code: 'QC-1', domain: 'fabric', kind: 'incoming',
      source: { kind: 'orderLine', orderId: 'ord-1', lineId: 'line-1' },
      incoming: { receiptId: 'rcpt-1', stockId: 'stk-1', quantity: 100, unit: '米', name: 'Wool' },
      factory: 'Mill One', location: 'WH1', contact: '', due: '2026-10-25',
      requestedBy: 'Owner', requesterId: 'u-owner', assignee: 'Owner', assigneeId: 'u-owner',
      state: 'reported', reportIds: ['qcr-1'], createdAt: '2026-10-20T00:00:00Z',
    } as any);
    seed.fulfillment.qcReports.push({
      id: 'qcr-1', taskId: 'qc-inc-1', domain: 'fabric', result: 'pass', report: 'R-1', opinion: 'OK',
      location: 'WH1', reviewer: 'Owner', reviewedAt: '2026-10-21T00:00:00Z', measurements: [], fileIds: [],
    } as any);
    seed.fulfillment.stock.push({
      id: 'stk-1', purchaseId: 'po-1', receiptId: 'rcpt-1', orderId: 'ord-1', lineId: 'line-1',
      name: 'Wool', unit: '米', quantity: 100, available: 0, locked: 100, location: 'WH1',
      positions: [{ location: 'WH1', available: 0 }], owner: '公司', createdAt: '2026-10-20T00:00:00Z',
    } as any);
    seed.fulfillment.purchases.push({
      id: 'po-1', code: 'PO-1', domain: 'fabric', kind: 'material', orderId: 'ord-1', lineId: 'line-1',
      supplierId: 'sup-1', supplier: 'Mill One', description: 'Wool', quantity: 100, received: 100,
      unit: '米', unitPrice: 10, currency: 'CNY', amount: 1000, due: '2026-10-30', destination: 'warehouse',
      terms: 'TT', state: 'approved', iqcRequired: true, reviewerIds: [], createdAt: '2026-10-20T00:00:00Z',
    } as any);
    seed.fulfillment.receipts.push({
      id: 'rcpt-1', purchaseId: 'po-1', quantity: 100, rejected: 0, destination: 'warehouse',
      location: 'WH1', date: '2026-10-20', evidence: 'ev', fileIds: [], actor: 'Owner', createdAt: '2026-10-20T00:00:00Z',
    } as any);
    seed.orders.push({
      id: 'ord-1', code: 'SO-1', type: 'fabric', customerId: 'cust-a', customer: 'Nordic Co',
      season: 'AW26', owner: 'Sales A', ownerId: 'u-sales-a', currency: 'USD', amount: 5000, due: '2026-12-01',
      state: '生产中', stage: 2, createdAt: '2026-10-01T00:00:00Z',
      governance: { status: 'approved', contract: { kind: 'external', poNumber: 'PO-C1' } },
    } as any);
    seed.orderLines.push({
      id: 'line-1', orderId: 'ord-1', style: 'ST-1', name: 'Wool', qty: 100, unit: '米', price: 50,
    } as any);
    stored.state = seed;
    stored.revision = 5;

    // 1. NON_REBASABLE_COMMAND: warehouse.save & market.relation.status reject stale revision immediately (409)
    await expect(repo.execute(owner, ws.id, {
      requestId: 'stale-wh-save',
      expectedRevision: 4,
      command: { type: 'fulfillment.claimInventory.warehouse.save', payload: { id: 'wh-1', code: 'WH1', name: 'Renamed', address: 'A', custodian: 'company', active: true } } as any,
    })).rejects.toMatchObject({ status: 409, code: 'REVISION_CONFLICT' });

    await expect(repo.execute(owner, ws.id, {
      requestId: 'stale-rel-status',
      expectedRevision: 4,
      command: { type: 'market.relation.status', payload: { id: 'rel-sup', status: 'archived' } } as any,
    })).rejects.toMatchObject({ status: 409, code: 'REVISION_CONFLICT' });

    // 2. erpReadKeys conflict: concurrent qcReport modification blocks stale fulfillment.qc.incoming.close (409)
    db.receipts.set(`${ws.id}:mist-revision:5`, {
      id: 'rev-marker-5',
      workspaceId: ws.id,
      requestId: 'mist-revision:5',
      actorId: 'u-owner',
      inputHash: 'm5',
      expectedRevision: 4,
      result: { revision: 5, changeKeys: [['k:fulfillment', 'k:qcReports', 'i:qcr-1']] },
    });
    await expect(repo.execute(owner, ws.id, {
      requestId: 'stale-iqc-close',
      expectedRevision: 4,
      command: { type: 'fulfillment.qc.incoming.close', payload: { id: 'qc-inc-1', decision: 'release', basis: 'ok' } } as any,
    })).rejects.toMatchObject({ status: 409, code: 'REVISION_CONFLICT' });
  });

  it('AS2-12: HR team member removal checks department scope atomically inside transaction against TOCTOU transfer', async () => {
    let txReads = 0;
    const outerTeam = { id: 'team-1', status: 'active', deletedAt: null, departmentId: 'dept-a' };
    const tx: any = {
      $queryRaw: vi.fn(async () => []),
      department: { findMany: vi.fn(async () => [{ id: 'dept-a', parentId: null }, { id: 'dept-b', parentId: null }]) },
      team: {
        // Simulates concurrent transfer of team-1 from dept-a to dept-b right before tx starts
        findFirst: vi.fn(async () => { txReads++; return { id: 'team-1', status: 'active', deletedAt: null, departmentId: 'dept-b' }; }),
        updateMany: vi.fn(async () => ({ count: 0 })),
      },
      teamMember: { updateMany: vi.fn(async () => ({ count: 0 })) },
      auditLog: { create: vi.fn(async () => ({})) },
    };
    const prisma: any = {
      department: tx.department,
      team: { findFirst: vi.fn(async () => outerTeam) },
      $transaction: vi.fn(async (fn: any) => fn(tx)),
    };
    const app = express();
    app.use(express.json());
    app.use('/hr', createHRRouter({ prisma, requireAuth: true }));

    const scopedHrToken = createAuthService().signToken({
      userId: 'u-hr-dept-a',
      companyId: COMPANY_A,
      roles: [],
      roleIds: [],
      departmentIds: ['dept-a'],
      permissions: ['hr:read', 'hr:write'],
    });
    const res = await request(app).delete('/hr/teams/team-1/members/u-emp').set('Authorization', `Bearer ${scopedHrToken}`);
    expect(res.status).toBe(403);
    expect(txReads).toBe(1);
    expect(tx.teamMember.updateMany).not.toHaveBeenCalled();
  });

  it('AS2-13: scopedTargetViolation inspects development.update payload.patch and blocks foreign orderId on platform.assistant.saveDraft', () => {
    const state = makeBaseState();
    state.devs.push(
      { id: 'dev-a', code: 'DV-A', name: 'Dev A', ownerId: 'u-sales-a', values: { name: 'Dev A', customer: 'cust-a' } } as any,
      { id: 'dev-b', code: 'DV-B', name: 'Dev B', ownerId: 'u-sales-b', values: { name: 'Dev B', customer: 'cust-b' } } as any,
    );
    state.orders.push(
      { id: 'ord-a', code: 'SO-A', type: 'fabric', customerId: 'cust-a', ownerId: 'u-sales-a' } as any,
      { id: 'ord-b', code: 'SO-B', type: 'fabric', customerId: 'cust-b', ownerId: 'u-sales-b' } as any,
    );
    const scopeA: MistDataScope = { actorId: 'u-sales-a', userIds: ['u-sales-a'], teamIds: [] };

    expect(scopedTargetViolation(state, scopeA, {
      type: 'development.update',
      payload: { devId: 'dev-a', patch: { sourceDevId: 'dev-b' } },
    })).toEqual({ path: 'devs', id: 'dev-b' });

    expect(scopedTargetViolation(state, scopeA, {
      type: 'platform.assistant.saveDraft',
      payload: { title: 'Draft', content: 'Hi', orderId: 'ord-b' },
    })).toEqual({ path: 'orders', id: 'ord-b' });

    expect(scopedTargetViolation(state, scopeA, {
      type: 'platform.assistant.saveDraft',
      payload: { title: 'Draft', content: 'Hi', orderId: 'ord-a' },
    })).toBeNull();
  });

  it('AS2-15: fulfillment.inventory.move enforces MAX_STOCK_MOVEMENTS on move/issue while allowing corrective return/release', () => {
    const state = makeBaseState();
    state.fulfillment.stock.push({
      id: 'stk-cap', orderId: 'ord-1', lineId: 'line-1', name: 'Wool', unit: '米',
      quantity: 100, available: 80, location: 'A1', positions: [{ location: 'A1', available: 80 }],
      owner: '公司', createdAt: '2026-10-01T00:00:00Z',
      reservations: [{ id: 'res-1', orderId: 'ord-1', lineId: 'line-1', purpose: 'hold', quantity: 10, at: '2026-10-01T00:00:00Z', actor: 'Owner' }],
    } as any);
    // Pre-seed an open issue movement plus fill up to MAX_STOCK_MOVEMENTS
    state.fulfillment.stockMovements.push({
      id: 'mv-issue-1', stockId: 'stk-cap', kind: 'issue', quantity: 20, location: 'Factory',
      sourceLocation: 'A1', person: 'Worker', note: 'issued', at: '2026-10-01T00:00:00Z', actor: 'Owner',
    } as any);
    const filler = {
      id: 'mv-pad', stockId: 'stk-cap', kind: 'move', quantity: 1, location: 'A1',
      person: 'P', note: 'N', at: '2026-10-01T00:00:00Z', actor: 'Owner',
    } as any;
    while (state.fulfillment.stockMovements.length < MAX_STOCK_MOVEMENTS) {
      state.fulfillment.stockMovements.push(filler);
    }

    const ctx = baseCtx();
    // Normal move & issue blocked at MAX_STOCK_MOVEMENTS
    expect(() => applyMistCommand(state, {
      type: 'fulfillment.inventory.move',
      payload: { id: 'stk-cap', kind: 'move', quantity: 5, location: 'A2', person: 'P', note: 'shift' },
    } as any, ctx)).toThrow(/库存流水数量已达上限/);

    expect(() => applyMistCommand(state, {
      type: 'fulfillment.inventory.move',
      payload: { id: 'stk-cap', kind: 'issue', quantity: 5, location: 'Line', person: 'P', note: 'issue' },
    } as any, ctx)).toThrow(/库存流水数量已达上限/);

    // Corrective return & reservation release remain unblocked to prevent deadlocking open holdings
    const returned = applyMistCommand(state, {
      type: 'fulfillment.inventory.move',
      payload: { id: 'stk-cap', kind: 'return', issueId: 'mv-issue-1', quantity: 5, location: 'A1', person: 'P', note: 'return' },
    } as any, ctx);
    expect(returned.state.fulfillment.stock.find(s => s.id === 'stk-cap')!.available).toBe(85);

    const released = applyMistCommand(returned.state, {
      type: 'fulfillment.stock.release',
      payload: { stockId: 'stk-cap', reservationId: 'res-1', reason: 'unwind' },
    } as any, ctx);
    expect(released.state.fulfillment.stock.find(s => s.id === 'stk-cap')!.reservations![0].releasedAt).toBeTruthy();
  });
});
