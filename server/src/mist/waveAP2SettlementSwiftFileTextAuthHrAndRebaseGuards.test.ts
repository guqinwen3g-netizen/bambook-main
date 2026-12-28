import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import express from 'express';
import request from 'supertest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import * as contract from '../shared/mistWorkspace';
import { applyMistCommand, createMistState, type MistContext, type MistState } from '../shared/mistWorkspace';
import { createAuthService } from '../auth/service';
import { createHRRouter } from '../hr/route';
import { createCompanyEmploymentService } from '../hr/companyEmploymentService';
import { updateOrganizationDepartment, retireOrganizationDepartment } from '../hr/organizationService';
import { runWithCompanyContext } from '../auth/requestCompanyContext';
import { invalidateAccountStatusCache } from '../auth/accountStatusGuard';
import { SYSTEM_ROLE_IDS } from '../_shared/rolePermissionMatrix';
import { projectState, maskSupplierBankTextWithHints } from './access';
import { maskPayeeSnapshotValue } from './agentRead';
import { MistPrivateFiles } from './files';
import { MistRepository } from './repository';
import { MemoryMistDatabase, testActor, testAuthority } from './__tests__/support';

const COMPANY_ID = '66666666-6666-4666-8666-666666666666';

function baseCtx(overrides?: Partial<MistContext>): MistContext {
  let seq = 0;
  return {
    id: () => `ap2-${++seq}`,
    consumeBusinessNumber: (prefix: string) => `${prefix}-2026-${String(++seq).padStart(4, '0')}`,
    now: '2026-10-20T08:00:00Z',
    actorId: 'u-a',
    actorName: 'Alice',
    members: [
      { id: 'u-a', name: 'Alice', active: true, groups: ['fabric', 'garment'] },
      { id: 'u-b', name: 'Bob', active: true, groups: ['fabric', 'garment'] },
      { id: 'owner', name: 'Owner', active: true, groups: ['fabric', 'garment'] },
    ],
    ...overrides,
  };
}

function makeBaseState(): MistState {
  const ctx = baseCtx();
  const state = createMistState(ctx, 'empty');
  state.settings.businessClock = { mode: 'fixed', at: '2026-10-20T08:00:00Z', timezone: 'Asia/Shanghai' };
  state.settings.companyProfile = {
    legalName: 'Northwind Textiles Ltd',
    englishName: 'Northwind Textiles Ltd',
    address: 'Suite 100',
    englishAddress: 'Suite 100',
    phone: '021-55550000',
    email: 'ops@example.com',
    taxId: '91310000000000000X',
    customsCode: '3100000001',
    bankName: 'Bank of Example',
    bankAccount: '6222021234567890888',
    swift: 'BKCHCNBJ300',
    defaultCurrency: 'USD',
  };
  state.bankAccounts = [{
    id: 'ba-usd', code: 'ACC-USD', name: 'USD Account', bankName: 'Bank of Example',
    accountNo: '6222029876543210999', currency: 'USD', openingBalance: 0, openingDate: '2026-01-01',
    default: true, closed: false,
  } as any];
  state.customers.push({
    id: 'cust-a', name: 'North Buyer', code: 'CA', country: 'SE', city: 'Stockholm', industry: 'Apparel',
    owner: 'Owner', ownerId: 'owner', grade: 'A', currency: 'USD', terms: 'TT 30', incoterm: 'FOB',
    categories: '面料', creditLimit: 100000, since: '2026-01-01',
  });
  state.market.suppliers.push({
    id: 'sup-1', code: 'S1', name: 'Mill Alpha', type: '面料厂', country: 'CN', address: 'Zone A',
    capabilities: '织造', capacity: 10000, capacityUnit: '米', leadDays: 20, status: 'active',
    contacts: [], fileIds: [], note: '', createdAt: ctx.now, updatedAt: ctx.now,
    bankAccounts: [{ id: 'sba-1', currency: 'CNY', bankName: 'ICBC', accountName: 'Mill Alpha Co', accountNo: '6222021234567890123', swift: 'ICBKCNBJ', isDefault: true, status: 'active', createdAt: ctx.now, updatedAt: ctx.now }],
  } as any);
  state.market.relations.push(
    { id: 'rel-cust-a', kind: 'customer', customerId: 'cust-a', partyId: 'cust-a', name: 'North Buyer', status: 'active', note: '', fileIds: [], createdAt: ctx.now, updatedAt: ctx.now } as any,
    { id: 'rel-sup-1', kind: 'supplier', supplierId: 'sup-1', partyId: 'sup-1', name: 'Mill Alpha', status: 'active', note: '', fileIds: [], createdAt: ctx.now, updatedAt: ctx.now } as any,
  );
  state.orders.push({
    id: 'ord-a', code: 'SO-A', customerId: 'cust-a', customer: 'North Buyer', type: 'fabric', season: 'AW26',
    currency: 'USD', amount: 10000, qty: 100, due: '2026-12-01', owner: 'Owner', ownerId: 'owner',
    state: '生产中', tone: 'accent', progress: 30, createdAt: ctx.now,
    governance: {
      status: 'approved', contract: { kind: 'external', poNumber: 'PO-A', paymentMethod: 'TT', paymentNote: 'TT 30', preShipmentPercent: 0, incoterm: 'FOB', deliveryPlace: 'Shanghai', tolerancePercent: 5, confirmationFileIds: [] },
      approvedSnapshot: {
        orderId: 'ord-a', code: 'SO-A', type: 'fabric', customerId: 'cust-a', customer: 'North Buyer',
        season: 'AW26', currency: 'USD', due: '2026-12-01',
        contract: { kind: 'external', poNumber: 'PO-A', paymentMethod: 'TT', paymentNote: 'TT 30', preShipmentPercent: 0, incoterm: 'FOB', deliveryPlace: 'Shanghai', tolerancePercent: 5, confirmationFileIds: [] },
        lines: [{ id: 'line-a', name: 'Wool Twill', style: 'WT-A', img: 'fabric', qty: 100, unit: '米', price: 100 }],
      },
    },
  } as any);
  state.orderLines.push({ id: 'line-a', orderId: 'ord-a', name: 'Wool Twill', style: 'WT-A', img: 'fabric', qty: 100, unit: '米', price: 100 } as any);
  return state;
}

describe('Wave AP2 backend 0-DDL settlement, SWIFT/fileText privacy, auth/HR & rebase guards', () => {
  let fileDir = '';

  beforeEach(async () => {
    fileDir = await mkdtemp(path.join(tmpdir(), 'bambook-ap2-'));
  });

  afterEach(async () => {
    if (fileDir) await rm(fileDir, { recursive: true, force: true });
    vi.restoreAllMocks();
  });

  it('AP2-01: payable.settlement.confirm rejects non-approved purchase contracts and reversed receipts', () => {
    const state = makeBaseState();
    state.fulfillment.purchases.push({
      id: 'po-1', code: 'PO-1', orderId: 'ord-a', lineId: 'line-a', domain: 'fabric', kind: 'material',
      supplierId: 'sup-1', supplier: 'Mill Alpha', description: 'Wool Twill', quantity: 100, received: 50,
      unit: '米', price: 20, currency: 'CNY', due: '2026-11-15', terms: 'TT 30', destination: '仓库',
      note: '', state: 'cancelled', fileIds: [], reviewerIds: [],
    } as any);
    state.fulfillment.receipts.push({
      id: 'rcpt-1', purchaseId: 'po-1', quantity: 50, rejected: 0, destination: 'warehouse',
      location: '仓A', date: '2026-10-18', evidence: '单据', fileIds: [], actor: '仓管', createdAt: '2026-10-18T00:00:00Z',
    } as any);
    state.payables = {
      bills: [], payments: [], allocations: [], plans: [], requests: [], reversals: [], deductions: [], prepaymentMoves: [],
      settlements: [{
        id: 'st-1', code: 'ST-1', purchaseId: 'po-1', purchaseCode: 'PO-1', supplierId: 'sup-1', supplier: 'Mill Alpha',
        currency: 'CNY', unit: '米', price: 20, quantity: 50, rejected: 0, amount: 1000, final: false,
        receiptIds: ['rcpt-1'], disputes: [], note: '', fileIds: [], state: 'pending',
        submitterId: 'u-a', submittedBy: 'Alice', submittedAt: '2026-10-19T00:00:00Z',
      } as any],
    };

    expect(() => applyMistCommand(state, {
      type: 'payable.settlement.confirm',
      payload: { id: 'st-1', prepaymentApplied: 0 },
    } as any, baseCtx({ actorId: 'u-b', actorName: 'Bob' }))).toThrow('不是已批准状态');

    state.fulfillment.purchases[0].state = 'approved';
    (state.fulfillment.receipts[0] as any).reversed = { at: '2026-10-19T01:00:00Z', actor: '仓管', reason: '误录' };
    expect(() => applyMistCommand(state, {
      type: 'payable.settlement.confirm',
      payload: { id: 'st-1', prepaymentApplied: 0 },
    } as any, baseCtx({ actorId: 'u-b', actorName: 'Bob' }))).toThrow('已冲回或不存在');
  });

  it('AP2-02: masks SWIFT / BIC:, SWIFT CODE:, BIC: in access.ts & agentRead.ts and masks settings events for agents', () => {
    const raw = 'Bank of Test · SWIFT / BIC: HSBCHKHHHKH · SWIFT CODE: CHASUS33 · BIC: DEUTDEFF500';
    const accessMasked = maskSupplierBankTextWithHints(raw, [], []);
    expect(accessMasked).not.toContain('HSBCHKHHHKH');
    expect(accessMasked).not.toContain('CHASUS33');
    expect(accessMasked).not.toContain('DEUTDEFF500');

    const agentMasked = maskPayeeSnapshotValue(raw);
    expect(agentMasked).not.toContain('HSBCHKHHHKH');
    expect(agentMasked).not.toContain('CHASUS33');
    expect(agentMasked).not.toContain('DEUTDEFF500');

    const state = makeBaseState();
    state.events.unshift({
      id: 'ev-settings-1',
      entityType: 'settings',
      entityId: 'companyProfile',
      actor: 'Admin',
      at: '2026-10-20T08:00:00Z',
      text: '更新收款账户：旧账号 6222021234567890888 SWIFT / BIC: OLDCHCNBJ11 换为新户',
    } as any);
    const agentActor = { ...testActor('owner'), actorKind: 'agent' } as any;
    const projected = projectState(state, agentActor, () => true, 'owner');
    const ev = projected.state.events.find(e => e.id === 'ev-settings-1')!;
    expect(ev.text).not.toContain('6222021234567890888');
    expect(ev.text).not.toContain('OLDCHCNBJ11');
  });

  it('AP2-03: repository.fileText masks cost, procurement price, profit margin & tax base on workspace files for limited actors', async () => {
    const db = new MemoryMistDatabase();
    const auth = testAuthority();
    auth.users.get('owner')!.permissions = ['*'];
    auth.users.set('reader', { active: true, permissions: ['orders:read', 'files:read'] });
    for (const uid of ['owner', 'reader']) db.companyMembers.push({ companyId: COMPANY_ID, userId: uid, status: 'active' });
    const files = new MistPrivateFiles(fileDir);
    const repo = new MistRepository(db as any, contract, files, auth.authorize, () => new Date('2026-10-20T08:00:00Z'));
    const owner: any = { ...testActor('owner'), companyId: COMPANY_ID };
    const reader: any = { ...testActor('reader'), permissions: ['orders:read', 'files:read'], roles: ['sales'], roleIds: ['role-admin'], companyId: COMPANY_ID };

    const created = await repo.create(owner, { name: 'AP2 FileText', seed: 'empty' }, true);
    const wid = created.id;
    const state = makeBaseState();
    state.memberIds = ['owner', 'reader'];
    const content = '合同摘要：采购单价 48.50 CNY，单位成本 32.00 CNY，毛利率 34.5%，进项税额 1,350.00 CNY，SWIFT / BIC: OLDCHCNBJ99。';
    const stored = await files.write(wid, { name: 'summary.txt', mimeType: 'text/plain', bytes: Buffer.from(content, 'utf8') }, '2026-10-20T08:00:00Z');
    state.files.push(stored as any);
    state.orders[0].governance!.contract.confirmationFileIds = [stored.id];
    db.workspaces.get(wid)!.state = state;

    const ownerText = (await repo.fileText(owner, wid, stored.id)).text;
    expect(ownerText).toContain('48.50');
    expect(ownerText).toContain('32.00');

    const readerText = (await repo.fileText(reader, wid, stored.id)).text;
    expect(readerText).not.toContain('48.50');
    expect(readerText).not.toContain('32.00');
    expect(readerText).not.toContain('34.5%');
    expect(readerText).not.toContain('1,350.00');
    expect(readerText).not.toContain('OLDCHCNBJ99');
  });

  it('AP2-05: hr/route.ts DELETE /teams/:id and POST /teams/:id/dissolve block department-bound actors outside their subtree', async () => {
    const authSvc = createAuthService();
    const deptA = '11111111-1111-4111-8111-111111111111';
    const deptB = '22222222-2222-4222-8222-222222222222';
    const teamB = '33333333-3333-4333-8333-333333333333';
    const fakePrisma: any = {
      team: {
        findFirst: vi.fn(async ({ where }: any) => (where?.id === teamB ? { id: teamB, departmentId: deptB } : null)),
      },
      department: {
        findMany: vi.fn(async () => [
          { id: deptA, parentId: null },
          { id: deptB, parentId: null },
        ]),
      },
      $transaction: vi.fn(async (fn: any) => fn(fakePrisma)),
    };
    const app = express();
    app.use(express.json());
    const boundToken = authSvc.signToken({
      userId: 'u-mgr-a',
      email: 'mgr-a@example.test',
      displayName: 'Mgr A',
      roles: ['member'],
      roleIds: [SYSTEM_ROLE_IDS.SALES_MANAGER],
      permissions: ['hr:read', 'hr:write'],
      companyId: COMPANY_ID,
      departmentIds: [deptA],
    });
    app.use('/api/hr', createHRRouter({ prisma: fakePrisma, requireAuth: true, authService: authSvc } as any));

    const delRes = await request(app).delete(`/api/hr/teams/${teamB}`).set('Authorization', `Bearer ${boundToken}`);
    expect(delRes.status).toBe(403);
    expect(delRes.body.error).toBe('FORBIDDEN');

    const dissolveRes = await request(app).post(`/api/hr/teams/${teamB}/dissolve`).set('Authorization', `Bearer ${boundToken}`).send({});
    expect(dissolveRes.status).toBe(403);
    expect(dissolveRes.body.error).toBe('FORBIDDEN');
  });

  it('AP2-06: organizationService revokes sessions on department head change and department retirement migration', async () => {
    const updatedUsers: Array<{ id: string; metadata: any }> = [];
    const now = new Date('2026-10-20T08:00:00Z');
    const deptOld = { id: 'dept-old', companyId: COMPANY_ID, name: 'Old Dept', parentId: 'co-root', status: 'active', headId: 'u-head', metadata: { businessAttributes: [] }, updatedAt: now };
    const deptNew = { id: 'dept-new', companyId: COMPANY_ID, name: 'New Dept', parentId: 'co-root', status: 'active', headId: null, metadata: { businessAttributes: [] }, updatedAt: now };
    const fakeTx: any = {
      department: {
        findUnique: vi.fn(async ({ where }: any) => (where.id === 'dept-old' ? deptOld : where.id === 'dept-new' ? deptNew : null)),
        findFirst: vi.fn(async () => null),
        updateMany: vi.fn(async () => ({ count: 1 })),
        findUniqueOrThrow: vi.fn(async () => ({ ...deptOld, headId: null })),
      },
      team: { count: vi.fn(async () => 0), updateMany: vi.fn(async () => ({ count: 0 })) },
      jobPosition: { count: vi.fn(async () => 0), updateMany: vi.fn(async () => ({ count: 0 })) },
      userRole: {
        findMany: vi.fn(async () => [{ userId: 'u-member-1' }]),
        updateMany: vi.fn(async () => ({ count: 1 })),
      },
      orderApprovalAuthority: { updateMany: vi.fn(async () => ({ count: 1 })) },
      userAccount: {
        count: vi.fn(async () => 1),
        findMany: vi.fn(async ({ where }: any) => {
          if (where?.id?.in) return where.id.in.map((id: string) => ({ id, metadata: {} }));
          return [{ id: 'u-member-1' }];
        }),
        update: vi.fn(async ({ where, data }: any) => { updatedUsers.push({ id: where.id, metadata: data.metadata }); return { id: where.id }; }),
        updateMany: vi.fn(async () => ({ count: 1 })),
      },
      employeeProfile: { findMany: vi.fn(async () => []) },
    };
    const fakePrisma: any = { $transaction: async (fn: any) => fn(fakeTx) };

    await runWithCompanyContext(COMPANY_ID, async () => {
      await updateOrganizationDepartment(fakePrisma, 'dept-old', {
        name: 'Old Dept',
        headId: null,
        expectedHeadId: 'u-head',
        expectedUpdatedAt: now.toISOString(),
      }, { canAssignHead: true });
    });
    expect(updatedUsers.map(u => u.id)).toContain('u-head');
    expect(typeof updatedUsers[0].metadata?.sessionsRevokedAt).toBe('string');

    updatedUsers.length = 0;
    await runWithCompanyContext(COMPANY_ID, async () => {
      await retireOrganizationDepartment(fakePrisma, 'dept-old', {
        targetDepartmentId: 'dept-new',
        expectedUpdatedAt: now.toISOString(),
      });
    });
    expect(updatedUsers.map(u => u.id)).toEqual(['u-head', 'u-member-1']);
  });

  it('AP2-07..15: blocks stale rebases for NON_REBASABLE_COMMAND and newly guarded erpReadKeys commands', async () => {
    const db = new MemoryMistDatabase();
    const auth = testAuthority();
    auth.users.get('owner')!.permissions = ['*'];
    for (const uid of ['owner', 'u-a', 'u-b']) db.companyMembers.push({ companyId: COMPANY_ID, userId: uid, status: 'active' });
    const files = new MistPrivateFiles(fileDir);
    const repo = new MistRepository(db as any, contract, files, auth.authorize, () => new Date('2026-10-20T08:00:00Z'));
    const owner: any = { ...testActor('owner'), companyId: COMPANY_ID };

    const created = await repo.create(owner, { name: 'AP2 Rebase', seed: 'empty' }, true);
    const wid = created.id;
    const state = makeBaseState();
    state.memberIds = ['owner', 'u-a', 'u-b'];
    state.market.quotations.push({
      id: 'q-v1', code: 'QT-1', rootId: 'q-v1', version: 1, customerId: 'cust-a', customer: 'North Buyer',
      currency: 'USD', status: 'Draft', validUntil: '2026-12-31', terms: 'TT 30', incoterm: 'FOB',
      lines: [{ id: 'ql-1', name: 'Wool Twill', style: 'WT-A', qty: 100, unit: '米', price: 20 }],
      total: 2000, createdAt: '2026-10-18T00:00:00Z', updatedAt: '2026-10-18T00:00:00Z',
    } as any);
    db.workspaces.get(wid)!.state = state;
    const rev1 = db.workspaces.get(wid)!.revision;

    // Bump revision with a concurrent bank payment on ba-usd (touches payments, not bankAccounts)
    db.workspaces.get(wid)!.state.payments.push({
      id: 'pay-ap2-1', date: '2026-10-19', payee: 'Freight Co', category: '物流费', currency: 'USD',
      amount: 100, accountId: 'ba-usd', reference: 'PAY-AP2-1', memo: 'freight',
    } as any);
    db.workspaces.get(wid)!.revision += 1;

    // AP2-07: editing ba-usd currency based on stale rev1 must be rejected (409) instead of silently rebasing
    await expect(repo.execute(owner, wid, {
      requestId: randomUUID(),
      expectedRevision: rev1,
      command: {
        type: 'finance.account.save',
        payload: { id: 'ba-usd', code: 'ACC-USD', name: 'USD Account', bankName: 'Bank of Example', accountNo: '6222029876543210999', currency: 'EUR', openingBalance: 0, openingDate: '2026-01-01' },
      },
    } as any)).rejects.toMatchObject({ status: 409, code: 'REVISION_CONFLICT' });

    // AP2-10: handover.account on stale rev1 must be rejected as non-rebasable (409)
    await expect(repo.execute(owner, wid, {
      requestId: randomUUID(),
      expectedRevision: rev1,
      command: {
        type: 'handover.account',
        payload: { fromUserId: 'u-a', toUserId: 'u-b', reason: '离职交接' },
      },
    } as any)).rejects.toMatchObject({ status: 409, code: 'REVISION_CONFLICT' });

    // AP2-13: freeze customer relation -> stale market.quotation.status must conflict (409)
    const revBeforeFreeze = db.workspaces.get(wid)!.revision;
    db.workspaces.get(wid)!.state.market.relations[0].status = 'frozen';
    db.workspaces.get(wid)!.revision += 1;
    await expect(repo.execute(owner, wid, {
      requestId: randomUUID(),
      expectedRevision: revBeforeFreeze,
      command: {
        type: 'market.quotation.status',
        payload: { id: 'q-v1', status: 'Sent' },
      },
    } as any)).rejects.toMatchObject({ status: 409, code: 'REVISION_CONFLICT' });
  });

  it('AP2-04: companyEmploymentService invalidates auth cache on job/department Transfer (not only Suspend/Resign)', async () => {
    const spy = vi.spyOn(await import('../auth/accountStatusGuard'), 'invalidateAccountStatusCache');
    const deptA = '11111111-1111-4111-8111-111111111111';
    const deptB = '22222222-2222-4222-8222-222222222222';
    const fakeTx: any = {
      $queryRaw: vi.fn(async () => []),
      company: { findUnique: vi.fn(async () => ({ id: COMPANY_ID, status: 'active' })) },
      companyMember: {
        findUnique: vi.fn(async ({ where }: any) => {
          const uid = where?.companyId_userId?.userId ?? 'u-emp';
          if (uid === 'u-admin') {
            return {
              companyId: COMPANY_ID,
              userId: 'u-admin',
              status: 'active',
              user: { id: 'u-admin', displayName: 'Admin', email: 'admin@example.test', status: 'active', deletedAt: null, primaryDeptId: null, metadata: {}, roles: [{ roleId: SYSTEM_ROLE_IDS.SUPER_ADMIN, role: { id: SYSTEM_ROLE_IDS.SUPER_ADMIN, code: 'SUPER_ADMIN', companyId: COMPANY_ID } }] },
            };
          }
          return {
            companyId: COMPANY_ID,
            userId: 'u-emp',
            status: 'active',
            user: { id: 'u-emp', displayName: 'Emp', email: 'emp@example.test', status: 'active', deletedAt: null, primaryDeptId: deptA, metadata: {}, roles: [{ roleId: SYSTEM_ROLE_IDS.SALES, departmentId: deptA, role: { id: SYSTEM_ROLE_IDS.SALES, code: 'SALES', companyId: COMPANY_ID } }] },
          };
        }),
        update: vi.fn(async () => ({})),
      },
      employeeProfile: {
        findUnique: vi.fn(async () => ({ id: 'ep-1', companyId: COMPANY_ID, userId: 'u-emp', employmentStatus: 'Regular', hireDate: '2026-01-01', positionId: SYSTEM_ROLE_IDS.SALES, deletedAt: null })),
        findFirst: vi.fn(async () => ({ id: 'ep-1', companyId: COMPANY_ID, userId: 'u-emp', employmentStatus: 'Regular', hireDate: '2026-01-01', positionId: SYSTEM_ROLE_IDS.SALES, deletedAt: null })),
        update: vi.fn(async () => ({})),
      },
      department: {
        findFirst: vi.fn(async ({ where }: any) => ({ id: where.id, companyId: COMPANY_ID, parentId: 'root', status: 'active' })),
        updateMany: vi.fn(async () => ({ count: 0 })),
      },
      role: {
        findFirst: vi.fn(async () => ({ id: SYSTEM_ROLE_IDS.SALES, code: 'SALES', companyId: COMPANY_ID })),
      },
      userRole: {
        findMany: vi.fn(async () => [{ id: 'ur-1', userId: 'u-emp', roleId: SYSTEM_ROLE_IDS.SALES, departmentId: deptA }]),
        updateMany: vi.fn(async () => ({ count: 1 })),
        deleteMany: vi.fn(async () => ({ count: 0 })),
        create: vi.fn(async () => ({ id: 'ur-2' })),
      },
      userAccount: { update: vi.fn(async () => ({})) },
      teamMember: { updateMany: vi.fn(async () => ({ count: 0 })) },
      team: { updateMany: vi.fn(async () => ({ count: 0 })) },
      orderApprovalAuthority: { updateMany: vi.fn(async () => ({ count: 0 })) },
      userPermissionOverrides: { updateMany: vi.fn(async () => ({ count: 0 })) },
      employmentEvent: { findFirst: vi.fn(async () => null), create: vi.fn(async ({ data }: any) => ({ id: 'ee-1', ...data })) },
      auditLog: { create: vi.fn(async () => ({})) },
    };
    const fakePrisma: any = { $transaction: async (fn: any) => fn(fakeTx) };
    const svc = createCompanyEmploymentService(fakePrisma, COMPANY_ID);
    await svc.recordEmploymentEvent('u-admin', {
      userId: 'u-emp',
      type: 'Transfer',
      effectiveDate: '2026-10-19',
      toDeptId: deptB,
      reason: '业务调动',
    });
    expect(fakeTx.userAccount.update).toHaveBeenCalled();
    expect(spy).toHaveBeenCalledWith('u-emp');
    invalidateAccountStatusCache('u-emp');
  });
});
