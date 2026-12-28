import { describe, expect, it, vi, afterEach } from 'vitest';
import express from 'express';
import request from 'supertest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { applyMistCommand, createMistState, mistCommandPermission, type MistCommand, type MistContext, type MistState } from '../shared/mistWorkspace';
import { scopedTargetViolation, scopedWriteViolation } from '../shared/mistDataScopeCore';
import { createAdminRouter } from '../admin/route';
import { createCompanyEmploymentService } from '../hr/companyEmploymentService';
import { SYSTEM_ROLE_IDS } from '../_shared/rolePermissionMatrix';
import { createAuthService } from '../auth/service';
import { MemoryMistDatabase, testAuthority } from './__tests__/support';
import { MistRepository } from './repository';
import { MistPrivateFiles } from './files';

afterEach(() => {
  vi.restoreAllMocks();
});

const COMPANY_A = '11111111-1111-4111-8111-111111111111';
const SALES_A = `role-sales@${COMPANY_A}`;
const ADMIN_A = `${SYSTEM_ROLE_IDS.ADMIN}@${COMPANY_A}`;

function baseCtx(overrides?: Partial<MistContext>) {
  let seq = 0;
  return {
    id: () => `ah2-${++seq}`,
    consumeBusinessNumber: (prefix: string) => `${prefix}-2026-${String(++seq).padStart(4, '0')}`,
    now: '2026-10-15T08:00:00Z',
    actorId: 'u-buyer',
    actorName: 'Alice',
    members: [
      { id: 'u-buyer', name: 'Alice', active: true, groups: ['fabric', 'garment'] as Array<'fabric' | 'garment'> },
      { id: 'u-mgr', name: 'Bob', active: true, groups: ['fabric', 'garment'] as Array<'fabric' | 'garment'> },
      { id: 'u-gm', name: 'Carol', active: true, groups: ['fabric', 'garment'] as Array<'fabric' | 'garment'> },
      { id: 'u-other', name: 'Dave', active: true, groups: ['fabric', 'garment'] as Array<'fabric' | 'garment'> },
    ],
    authority: {
      supplier: {
        'supplierCommitment.approvers.purchase.fabric': { version: 1, userIds: ['u-mgr', 'u-gm'] },
        'supplierCommitment.approvers.processing.fabric': { version: 1, userIds: ['u-mgr', 'u-gm'] },
      },
      orderReviewerIds: { fabric: ['u-mgr', 'u-gm'], garment: ['u-mgr', 'u-gm'] },
      claimReviewerId: 'u-gm',
      claimReviewerIds: ['u-gm'],
    },
    ...overrides,
  } as MistContext;
}

function createFixture() {
  const ctx = baseCtx();
  const state = createMistState(ctx, 'empty');
  state.settings.companyProfile = {
    legalName: 'Sample Textile Co., Ltd.',
    englishName: 'Sample Textile Co., Ltd.',
    address: 'Industrial Park 1',
    englishAddress: 'Industrial Park 1',
    phone: '0510-00000000',
    email: 'ops@sample.test',
    taxId: '91320000000000001X',
  };
  state.customers.push(
    { id: 'cust-a', name: 'North Buyer', code: 'C-A', country: 'SE', city: 'Stockholm', industry: 'Apparel', owner: 'Alice', ownerId: 'u-buyer', grade: 'A', currency: 'USD', terms: 'TT 30', incoterm: 'FOB', categories: '面料', creditLimit: 100000, since: '2026-01-01' },
    { id: 'cust-b', name: 'South Buyer', code: 'C-B', country: 'DE', city: 'Berlin', industry: 'Apparel', owner: 'Dave', ownerId: 'u-other', grade: 'A', currency: 'USD', terms: 'TT 30', incoterm: 'FOB', categories: '面料', creditLimit: 100000, since: '2026-01-01' },
  );
  state.market.suppliers.push(
    { id: 'sup-1', code: 'SUP-01', name: 'Mill Alpha', type: '面料厂', country: 'CN', address: 'Zone A', capabilities: '织造', capacity: 10000, capacityUnit: '米', leadDays: 20, status: 'active', contacts: [{ id: 'sc-1', name: 'Contact One', role: 'Sales', email: 'c1@mill.test', phone: '13800000001', primary: true }], fileIds: [], note: '', createdAt: ctx.now, updatedAt: ctx.now } as any,
    { id: 'sup-garment', code: 'SUP-02', name: 'Garment Beta', type: '成衣厂', country: 'CN', address: 'Zone B', capabilities: '缝制', capacity: 5000, capacityUnit: '件', leadDays: 25, status: 'active', contacts: [], fileIds: [], note: '', createdAt: ctx.now, updatedAt: ctx.now } as any,
  );
  state.market.relations.push(
    { id: 'rel-sup-1', name: 'Mill Alpha', category: 'Supplier', customerId: '', supplierId: 'sup-1', country: 'CN', address: 'Zone A', aliases: [], status: 'active', contacts: [{ id: 'sc-1', name: 'Contact One', role: 'Sales', email: 'c1@mill.test', phone: '13800000001', primary: true }], fileIds: [], note: '', createdAt: ctx.now, updatedAt: ctx.now } as any,
  );
  state.files.push({ id: 'po-file', name: 'po.pdf', mimeType: 'application/pdf', size: 120, storageKey: 'test/po', createdAt: ctx.now });

  let cur = state;
  const run = (command: MistCommand, override?: Partial<MistContext>) => {
    const res = applyMistCommand(cur, command, { ...ctx, ...override });
    cur = res.state;
    return res.result;
  };
  const createOrder = (customerId: string, ownerId: string, style: string, approve = true) => {
    const orderId = run({
      type: 'order.create',
      payload: {
        type: 'fabric',
        customerId,
        season: 'AW26',
        currency: 'USD',
        due: '2026-12-10',
        ownerId,
        lines: [{ name: `Fabric ${style}`, style, img: 'clay', qty: 500, unit: '米', price: 4.5 }],
      },
    }).orderId!;
    if (approve) {
      run({
        type: 'order.governance.saveDraft',
        payload: {
          orderId,
          input: {
            kind: 'external', poNumber: `PO-${style}`, confirmationFileIds: ['po-file'],
            internalPurpose: '', receiver: '', paymentMethod: 'TT', depositPercent: 0,
            preShipmentPercent: 0, paymentNote: '无定金', incoterm: 'FOB', deliveryPlace: '上海',
          },
        },
      }, { actorId: ownerId, actorName: ownerId });
      run({ type: 'order.governance.submit', payload: { orderId } }, { actorId: ownerId, actorName: ownerId });
      run({ type: 'order.governance.decide', payload: { id: orderId, decision: 'approved', note: '同意' } }, { actorId: 'u-mgr', actorName: 'Bob' });
    }
    return orderId;
  };

  return { get state() { return cur; }, set state(next: MistState) { cur = next; }, ctx, run, createOrder };
}

describe('Wave AH2 backend security & business invariants', () => {
  it('AH2-01 [P0]: POST /admin/users blocks company admin from reactivating soft-deleted, erased, or platform-disabled users', async () => {
    const ownerToken = () => createAuthService().signToken({
      userId: 'u-owner',
      email: 'owner@company-a.test',
      displayName: 'Owner',
      roles: ['owner'],
      roleIds: [`${SYSTEM_ROLE_IDS.SUPER_ADMIN}@${COMPANY_A}`],
      companyId: COMPANY_A,
      permissions: ['users:read', 'users:write', 'users:admin', 'roles:read', 'roles:write'],
      departmentIds: [],
    } as any);
    const platformToken = () => createAuthService().signToken({
      userId: 'u-plat',
      email: 'plat@platform.test',
      displayName: 'Platform',
      roles: ['platform_admin'],
      roleIds: [],
      platformRole: 'platform_admin',
      permissions: ['users:read', 'users:write', 'users:admin', 'roles:read', 'roles:write'],
      departmentIds: [],
    } as any);

    const buildApp = (existing: any) => {
      const salesRole = { id: SALES_A, name: '业务员', code: SYSTEM_ROLE_IDS.SALES, isSystem: true, companyId: COMPANY_A };
      const dept = { id: 'dept-a', name: '业务部', parentId: `root@${COMPANY_A}`, status: 'active', companyId: COMPANY_A };
      const tx: any = {
        $queryRaw: vi.fn(async () => []),
        role: { findMany: vi.fn(async () => [salesRole]), findUnique: vi.fn(async () => salesRole), findFirst: vi.fn(async () => salesRole) },
        department: { findFirst: vi.fn(async () => dept), findUnique: vi.fn(async () => dept) },
        company: { findUnique: vi.fn(async () => ({ id: COMPANY_A, status: 'active', seatLimit: 10, settings: {} })) },
        userAccount: {
          findFirst: vi.fn(async () => existing),
          findUnique: vi.fn(async () => existing),
          update: vi.fn(async ({ data }: any) => ({ ...existing, ...data })),
          create: vi.fn(async ({ data }: any) => ({ id: 'u-new', ...data })),
        },
        companyMember: {
          findMany: vi.fn(async () => [{ companyId: COMPANY_A, status: 'suspended' }]),
          count: vi.fn(async () => 1),
          upsert: vi.fn(async () => ({})),
        },
        userRole: {
          findMany: vi.fn(async () => [{ roleId: SALES_A, role: salesRole }]),
          deleteMany: vi.fn(async () => ({ count: 0 })),
          create: vi.fn(async () => ({})),
        },
        employeeProfile: { findFirst: vi.fn(async () => null) },
        auditLog: { create: vi.fn(async () => ({})) },
      };
      const prisma: any = {
        ...tx,
        $transaction: vi.fn(async (fn: any) => fn(tx)),
      };
      const app = express();
      app.use(express.json());
      app.use('/admin', createAdminRouter({ prisma }));
      return { app, tx };
    };

    const body = { displayName: 'Member', email: 'member@company-a.test', password: 'NewPassword123!', roles: [SALES_A], departmentId: 'dept-a' };

    // Case 1: soft-deleted account
    const softDeleted = buildApp({ id: 'u-del', email: 'member@company-a.test', status: 'disabled', deletedAt: BigInt(1700000000000), platformRole: null, metadata: {} });
    const resDel = await request(softDeleted.app).post('/admin/users').set('Authorization', `Bearer ${ownerToken()}`).send(body);
    expect(resDel.status).toBe(409);
    expect(resDel.body.error).toBe('ACCOUNT_UNAVAILABLE');
    expect(softDeleted.tx.userAccount.update).not.toHaveBeenCalled();

    // Case 2: platform-disabled account
    const platDisabled = buildApp({ id: 'u-pdis', email: 'member@company-a.test', status: 'disabled', deletedAt: null, platformRole: null, metadata: { disabledByPlatform: true } });
    const resPdis = await request(platDisabled.app).post('/admin/users').set('Authorization', `Bearer ${ownerToken()}`).send(body);
    expect(resPdis.status).toBe(409);
    expect(resPdis.body.error).toBe('ACCOUNT_UNAVAILABLE');
    expect(platDisabled.tx.userAccount.update).not.toHaveBeenCalled();

    // Case 3: platform disable-account marks disabledByPlatform: true
    const platTarget = buildApp({ id: 'u-target', email: 'member@company-a.test', status: 'active', deletedAt: null, platformRole: null, metadata: {} });
    const resDisable = await request(platTarget.app).post('/admin/users/u-target/disable-account').set('Authorization', `Bearer ${platformToken()}`).send();
    expect(resDisable.status).toBe(200);
    expect(platTarget.tx.userAccount.update).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({
        status: 'disabled',
        metadata: expect.objectContaining({ disabledByPlatform: true }),
      }),
    }));
  });

  it('AH2-02 [P0]: scopedTargetViolation & scopedWriteViolation reject inventory.shipment link/unlink/correct on cross-team shared shipments', () => {
    const f = createFixture();
    const orderA = f.createOrder('cust-a', 'u-buyer', 'SA-01');
    const orderB = f.createOrder('cust-b', 'u-other', 'SB-01');
    const lineA = f.state.orderLines.find(l => l.orderId === orderA)!;
    const lineB = f.state.orderLines.find(l => l.orderId === orderB)!;
    f.state.fulfillment.stock.push({
      id: 'stk-a', sourceKind: 'purchase', purchaseId: 'po-a', orderId: orderA, lineId: lineA.id,
      name: 'Fabric SA', unit: '米', quantity: 200, available: 100, location: 'A1', positions: [{ location: 'A1', available: 100 }],
      owner: '公司', createdAt: f.ctx.now,
    } as any);
    f.state.fulfillment.stockMovements.push({
      id: 'iss-a', stockId: 'stk-a', kind: 'issue', quantity: 100, location: 'A1', person: 'Alice', note: '出库', at: f.ctx.now, actor: 'Alice',
    } as any);
    f.state.fulfillment.shipments.push({
      id: 'shp-shared', code: 'SHP-SHARED', state: 'planned', lines: [
        { orderId: orderA, lineId: lineA.id, quantity: 100, productionId: 'prod-a' },
        { orderId: orderB, lineId: lineB.id, quantity: 100, productionId: 'prod-b' },
      ],
    } as any);

    const scopeA = { kind: 'scoped' as const, userIds: ['u-buyer'], customerIds: ['cust-a'], actorId: 'u-buyer', departments: ['fabric' as const] };
    expect(scopedTargetViolation(f.state, scopeA, {
      type: 'fulfillment.inventory.shipment.link',
      payload: { issueId: 'iss-a', shipmentId: 'shp-shared', evidence: 'ok' },
    })).toEqual({ path: 'fulfillment.shipments', id: 'shp-shared' });

    // Even if an existing link points to shp-shared, unlink/correct must be blocked
    const afterLinked = structuredClone(f.state);
    afterLinked.fulfillment.stockMovements[0].shipmentLink = { shipmentId: 'shp-shared', productionId: 'prod-a', evidence: 'ok', actor: 'Alice', at: f.ctx.now };
    expect(scopedWriteViolation(f.state, afterLinked, scopeA)).toEqual({ path: 'fulfillment.stockMovements', id: 'iss-a' });
    expect(scopedTargetViolation(afterLinked, scopeA, {
      type: 'fulfillment.inventory.shipment.unlink',
      payload: { issueId: 'iss-a', reason: 'test' },
    })).toEqual({ path: 'fulfillment.shipments', id: 'shp-shared' });
    expect(scopedTargetViolation(afterLinked, scopeA, {
      type: 'fulfillment.inventory.shipment.correct',
      payload: { issueId: 'iss-a', reason: 'test', evidence: 'ev' },
    })).toEqual({ path: 'fulfillment.shipments', id: 'shp-shared' });
  });

  it('AH2-03 [P1]: scopedTargetViolation blocks save/submit/withdraw/send/confirm/amend/document on cross-team merged PO group', () => {
    const f = createFixture();
    const orderA = f.createOrder('cust-a', 'u-buyer', 'PA-01');
    const orderB = f.createOrder('cust-b', 'u-other', 'PB-01');
    const lineA = f.state.orderLines.find(l => l.orderId === orderA)!;
    const lineB = f.state.orderLines.find(l => l.orderId === orderB)!;
    const batchRes = f.run({
      type: 'fulfillment.procurement.saveBatch',
      payload: {
        kind: 'finished', supplierId: 'sup-1', currency: 'CNY', due: '2026-11-20', terms: '月结30天', destination: '上海仓', note: '', fileIds: [],
        items: [
          { orderId: orderA, lineId: lineA.id, description: 'A', quantity: 500, unit: '米', price: 20 },
          { orderId: orderB, lineId: lineB.id, description: 'B', quantity: 500, unit: '米', price: 20 },
        ],
      },
    });
    const poAId = (batchRes as any).ids[0] as string;
    const scopeA = { kind: 'scoped' as const, userIds: ['u-buyer'], customerIds: ['cust-a'], actorId: 'u-buyer', departments: ['fabric' as const] };

    for (const cmdType of [
      'fulfillment.procurement.save',
      'fulfillment.procurement.submit',
      'fulfillment.procurement.withdraw',
      'fulfillment.procurement.send',
      'fulfillment.procurement.confirm',
      'fulfillment.procurement.amend',
      'fulfillment.procurement.document',
    ]) {
      expect(scopedTargetViolation(f.state, scopeA, { type: cmdType, payload: { id: poAId } }))
        .toEqual({ path: 'fulfillment.purchases', id: poAId });
    }
  });

  it('AH2-04 [P1]: market.contact.save/delete on supplier-only relation requires suppliers:write', () => {
    const f = createFixture();
    const canOnlyRelations = (perm: string) => perm === 'relations:write';

    expect(() => f.run({
      type: 'market.contact.save',
      payload: { kind: 'relation', parentId: 'rel-sup-1', name: 'Injected', role: 'Boss', email: 'x@mill.test', phone: '123', primary: true },
    }, { can: canOnlyRelations })).toThrow('维护供应商联系人需要供应商编辑权限');

    expect(() => f.run({
      type: 'market.contact.delete',
      payload: { kind: 'relation', parentId: 'rel-sup-1', id: 'sc-1' },
    }, { can: canOnlyRelations })).toThrow('维护供应商联系人需要供应商编辑权限');

    expect(f.state.market.suppliers[0].contacts).toHaveLength(1);
  });

  it('AH2-05 [P1]: team.nudge via MistRepository enforces canReadTarget module permission and read-projection visibility', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'mist-ah2-nudge-'));
    try {
      const db = new MemoryMistDatabase();
      const auth = testAuthority();
      auth.users.set('u-lead', { active: true, permissions: ['relations:admin', 'orders:read'] }); // NO invoices:read!
      auth.users.set('u-fin-lead', { active: true, permissions: ['relations:admin', 'invoices:read'] });
      auth.users.set('u-staff', { active: true, permissions: ['orders:read'] });
      db.companyMembers.push(
        { companyId: COMPANY_A, userId: 'u-lead', status: 'active' },
        { companyId: COMPANY_A, userId: 'u-fin-lead', status: 'active' },
        { companyId: COMPANY_A, userId: 'u-staff', status: 'active' },
      );
      db.accounts.set('u-lead', { displayName: 'Lead' });
      db.accounts.set('u-fin-lead', { displayName: 'FinLead' });
      db.accounts.set('u-staff', { displayName: 'Staff' });
      const now = '2026-10-15T08:00:00Z';
      const state = createMistState({ id: randomUUID, now, actorId: 'u-fin-lead', actorName: 'FinLead' }, 'empty');
      state.invoices.push({
        id: 'inv-secret', code: 'CI-SECRET-99', orderId: 'ord-1', order: 'SO-1', customerId: 'cust-a', customer: 'North Buyer',
        due: '2026-11-01', amount: 1000, open: 1000, currency: 'USD', issuedAt: '2026-10-10',
      } as any);
      const workspaceId = randomUUID();
      db.workspaces.set(workspaceId, { id: workspaceId, ownerId: 'u-fin-lead', companyId: COMPANY_A, slug: `company@${COMPANY_A}`, name: 'Co', revision: 1, state, createdAt: new Date(), updatedAt: new Date() });
      const repo = new MistRepository(db, { createMistState, applyMistCommand, mistCommandPermission }, new MistPrivateFiles(dir), auth.authorize, () => new Date(now));

      // Actor with company-wide admin role but WITHOUT invoices:read -> 403 FORBIDDEN from AH2-05
      await expect(repo.execute(
        { userId: 'u-lead', displayName: 'Lead', roleIds: [`${SYSTEM_ROLE_IDS.ADMIN}@${COMPANY_A}`], roles: [SYSTEM_ROLE_IDS.ADMIN], companyId: COMPANY_A, authorizationLoaded: true } as any,
        workspaceId,
        {
          requestId: randomUUID(),
          expectedRevision: 1,
          command: { type: 'team.nudge', payload: { assigneeId: 'u-staff', title: '跟进开票', due: '2026-10-20', target: { view: 'invoices', id: 'inv-secret' } } },
        },
      )).rejects.toMatchObject({ status: 403, code: 'FORBIDDEN', message: '无权督办该业务模块的记录' });

      // Actor WITH invoices:read targeting nonexistent invoice -> 404 NOT_FOUND
      await expect(repo.execute(
        { userId: 'u-fin-lead', displayName: 'FinLead', roleIds: [`${SYSTEM_ROLE_IDS.ADMIN}@${COMPANY_A}`], roles: [SYSTEM_ROLE_IDS.ADMIN], companyId: COMPANY_A, authorizationLoaded: true } as any,
        workspaceId,
        {
          requestId: randomUUID(),
          expectedRevision: 1,
          command: { type: 'team.nudge', payload: { assigneeId: 'u-staff', title: '跟进开票', due: '2026-10-20', target: { view: 'invoices', id: 'inv-does-not-exist' } } },
        },
      )).rejects.toMatchObject({ status: 404, code: 'NOT_FOUND' });
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('AH2-06 [P1]: market.product.save blocks currency/unit change on costed product when actor lacks cost permission', () => {
    const f = createFixture();
    const created = f.run({
      type: 'market.product.save',
      payload: {
        input: {
          sku: 'FAB-001', name: 'Cotton Twill', category: 'fabric', season: 'AW26',
          supplierId: '', supplierCode: '', composition: '100% Cotton', specification: '240gsm',
          color: 'Black', unit: '米', cost: '70.00', currency: 'CNY', sourceDevId: '', sourceVersionId: '', fileIds: [], note: '',
        },
      },
    }, { can: () => true });

    const noCostPerms = (p: string) => p === 'products:write' || p === 'products:read';
    // Changing currency from CNY -> USD must throw 403
    expect(() => f.run({
      type: 'market.product.save',
      payload: {
        id: created.id,
        input: {
          sku: 'FAB-001', name: 'Cotton Twill', category: 'fabric', season: 'AW26',
          supplierId: '', supplierCode: '', composition: '100% Cotton', specification: '240gsm',
          color: 'Black', unit: '米', cost: '', currency: 'USD', sourceDevId: '', sourceVersionId: '', fileIds: [], note: '',
        },
      },
    }, { can: noCostPerms })).toThrow('变更币种或计价单位需要成本修改权限');

    // Changing unit from 米 -> 公斤 must throw 403
    expect(() => f.run({
      type: 'market.product.save',
      payload: {
        id: created.id,
        input: {
          sku: 'FAB-001', name: 'Cotton Twill', category: 'fabric', season: 'AW26',
          supplierId: '', supplierCode: '', composition: '100% Cotton', specification: '240gsm',
          color: 'Black', unit: '公斤', cost: '', currency: 'CNY', sourceDevId: '', sourceVersionId: '', fileIds: [], note: '',
        },
      },
    }, { can: noCostPerms })).toThrow('变更币种或计价单位需要成本修改权限');

    // Keeping same currency/unit and editing note succeeds and retains 70.00 cost
    f.run({
      type: 'market.product.save',
      payload: {
        id: created.id,
        input: {
          sku: 'FAB-001', name: 'Cotton Twill', category: 'fabric', season: 'AW26',
          supplierId: '', supplierCode: '', composition: '100% Cotton', specification: '240gsm',
          color: 'Black', unit: '米', cost: '', currency: 'CNY', sourceDevId: '', sourceVersionId: '', fileIds: [], note: 'Updated note',
        },
      },
    }, { can: noCostPerms });
    expect(f.state.market.products.find(p => p.id === created.id)?.cost).toBe('70.00');
  });

  it('AH2-07 [P1]: development.material.add with offerSupplierId requires cost-read permission in addition to suppliers:read', () => {
    const f = createFixture();
    const trimId = f.run({
      type: 'market.product.save',
      payload: {
        input: {
          sku: 'TRM-001', name: 'Horn Button', category: 'trimming', season: 'AW26',
          supplierId: '', supplierCode: '', composition: '', specification: '18mm',
          color: 'Brown', unit: '粒', cost: '0.50', currency: 'CNY', sourceDevId: '', sourceVersionId: '', fileIds: [], note: '',
        },
      },
    }, { can: () => true }).id!;
    f.run({
      type: 'market.product.source.save',
      payload: {
        productId: trimId, supplierId: 'sup-1', price: '0.50', currency: 'CNY', moq: '1000', leadDays: 10, note: '',
        quoteTerms: { date: '2026-10-10', unit: '粒', moqUnit: '粒', conditions: '含税单色起订', fileIds: ['po-file'] },
      },
    }, { can: () => true });
    const devRes = f.run({
      type: 'development.submit',
      payload: {
        values: {
          domain: 'garment', name: 'Wool Coat', customer: 'cust-a', style: 'WC-01', season: 'AW26',
          category: '大衣', kind: 'new', fabric: 'Wool', color: 'Black', target: '', sizeBase: 'M',
          goal: 'Sample', factories: ['sup-garment'], due: '2026-11-20', collaborators: [], sampleQuantity: 1,
        },
        fileIds: [],
      },
    }, { can: () => true });
    const devId = devRes.devId!;
    const versionId = f.state.devs.find(d => d.id === devId)!.versionIds[0];

    const noCostCan = (p: string) => ['products:read', 'products:write', 'suppliers:read'].includes(p);
    expect(() => f.run({
      type: 'development.material.add',
      payload: { devId, versionId, productId: trimId, nature: 'existing', position: '前门襟', dosage: '6', unit: '粒', offerSupplierId: 'sup-1' },
    }, { can: noCostCan })).toThrow('没有供应商报价读取权限');
  });

  it('AH2-08 [P1]: market.product.save & market.import(product) require suppliers:read when referencing a supplier', () => {
    const f = createFixture();
    const noSupRead = (p: string) => p === 'products:write' || p === 'products:read';

    expect(() => f.run({
      type: 'market.product.save',
      payload: {
        input: {
          sku: 'P-NOSUP', name: 'Test', category: 'fabric', season: 'AW26',
          supplierId: 'sup-1', supplierCode: '', composition: '', specification: '',
          color: '', unit: '米', cost: '0', currency: 'CNY', sourceDevId: '', sourceVersionId: '', fileIds: [], note: '',
        },
      },
    }, { can: noSupRead })).toThrow('关联产品供应商需要供应商查看权限');

    expect(() => f.run({
      type: 'market.import',
      payload: {
        kind: 'product',
        rows: [{ sku: 'IMP-1', name: 'Imported Fabric', category: '面料', unit: '米', supplier: 'Mill Alpha' }],
      },
    }, { can: noSupRead })).toThrow('导入关联供应商需要供应商查看权限');
  });

  it('AH2-09 [P1]: fulfillment.procurement.amend blocks single-line due change on multi-line merged PO while allowing price/qty change', () => {
    const f = createFixture();
    const order1 = f.createOrder('cust-a', 'u-buyer', 'GRP-01');
    const order2 = f.createOrder('cust-a', 'u-buyer', 'GRP-02');
    const line1 = f.state.orderLines.find(l => l.orderId === order1)!;
    const line2 = f.state.orderLines.find(l => l.orderId === order2)!;
    const batch = f.run({
      type: 'fulfillment.procurement.saveBatch',
      payload: {
        kind: 'finished', supplierId: 'sup-1', currency: 'CNY', due: '2026-11-15', terms: '月结30天', destination: '上海仓', note: '', fileIds: [],
        items: [
          { orderId: order1, lineId: line1.id, description: 'L1', quantity: 500, unit: '米', price: 20 },
          { orderId: order2, lineId: line2.id, description: 'L2', quantity: 500, unit: '米', price: 22 },
        ],
      },
    });
    const [po1Id] = (batch as any).ids as string[];
    f.run({ type: 'fulfillment.procurement.submit', payload: { id: po1Id } });
    f.run({ type: 'fulfillment.procurement.decide', payload: { id: po1Id, decision: 'approved', note: 'OK' } }, { actorId: 'u-mgr', actorName: 'Bob' });

    // Changing due on one member of merged PO must be blocked
    expect(() => f.run({
      type: 'fulfillment.procurement.amend',
      payload: { id: po1Id, quantity: 500, price: 20, due: '2026-11-25', reason: '延期', evidence: '供应商确认' },
    })).toThrow('合并采购单不能单独变更单条明细交期');

    // Changing price while keeping due unchanged succeeds
    expect(f.run({
      type: 'fulfillment.procurement.amend',
      payload: { id: po1Id, quantity: 500, price: 21, due: '2026-11-15', reason: '调价', evidence: '供应商确认' },
    }).id).toBeTruthy();
  });

  it('AH2-10 [P1]: development.update enforces product binding, sourceDevId validation, and locks charged/customerId after billing', () => {
    const f = createFixture();
    const devRes = f.run({
      type: 'development.submit',
      payload: {
        values: {
          domain: 'fabric', name: 'Linen Blend', customer: 'cust-a', style: 'LN-01', season: 'AW26',
          category: '面料', kind: 'new', fabric: 'Linen', color: 'Beige', target: '', sizeBase: '',
          goal: 'New dev', factories: ['sup-1'], due: '2026-11-20', collaborators: [], sampleQuantity: 5, sampleForm: '米样', sampleUnit: '米', charged: true,
        },
        fileIds: [],
      },
    }, { can: () => true });
    const devId = devRes.devId!;

    // Rejects invalid sourceProductId without products:read
    expect(() => f.run({
      type: 'development.update',
      payload: { devId, patch: { sourceProductId: 'nonexistent-prod' } },
    }, { can: () => false })).toThrow('没有查看来源产品档案的权限');

    // Rejects kind !== 'new' without sourceDevId
    expect(() => f.run({
      type: 'development.update',
      payload: { devId, patch: { kind: 'rev', sourceDevId: '' } },
    }, { can: () => true })).toThrow('请选择来源开发案');

    // Attach active billing invoice -> turning charged off or switching customerId must fail
    f.state.invoices.push({
      id: 'inv-dev-ah2', code: 'CI-DEV-AH2', devId, orderId: '', customerId: 'cust-a', customer: 'North Buyer',
      due: '2026-12-01', amount: 300, open: 300, currency: 'USD', issuedAt: '2026-10-15',
    } as any);
    expect(() => f.run({
      type: 'development.update',
      payload: { devId, patch: { charged: false } },
    }, { can: () => true })).toThrow('不能取消收费标记');

    expect(() => f.run({
      type: 'development.update',
      payload: { devId, patch: { customer: 'cust-b' } },
    }, { can: () => true })).toThrow('不能变更客户归属');
  });

  it('AH2-11 [P1] & AH2-12 [P1]: voidOrder blocks bound stock/special holds, auto-releases normal reservations & cleans draft invoices; platform.invoice.save blocks void/cancelled orders', () => {
    const f = createFixture();
    const draftOrderId = f.createOrder('cust-a', 'u-buyer', 'VOID-01', false);
    const line = f.state.orderLines.find(l => l.orderId === draftOrderId)!;

    // Seed a company stock lot and reserve it for draftOrderId
    f.state.fulfillment.stock.push({
      id: 'stk-free', sourceKind: 'other', orderId: 'other-ord', lineId: 'other-line',
      name: 'Cotton', unit: '米', quantity: 200, available: 200, location: 'A1', positions: [{ location: 'A1', available: 200 }],
      owner: '公司', createdAt: f.ctx.now,
    } as any);
    f.run({
      type: 'fulfillment.stock.reserve',
      payload: { stockId: 'stk-free', orderId: draftOrderId, lineId: line.id, quantity: 50, purpose: '备料' },
    });
    // Also add an unissued Draft platform invoice for draftOrderId
    f.run({
      type: 'platform.invoice.save',
      payload: { orderId: draftOrderId, due: '2026-12-30', amount: 100, note: '草稿' },
    });
    expect(f.state.platform.invoiceDrafts.some(d => d.orderId === draftOrderId)).toBe(true);

    // Add bound non-zero stock on draftOrderId -> voidOrder must block
    f.state.fulfillment.stock.push({
      id: 'stk-bound', sourceKind: 'other', orderId: draftOrderId, lineId: line.id,
      name: 'Bound Lot', unit: '米', quantity: 10, available: 10, location: 'B1', positions: [{ location: 'B1', available: 10 }],
      owner: '公司', createdAt: f.ctx.now,
    } as any);
    expect(() => f.run({ type: 'order.governance.void', payload: { orderId: draftOrderId, reason: '取消' } }))
      .toThrow('订单已有在库或锁定库存');

    // Clear bound stock -> voidOrder succeeds, releases ordinary reservation, and cleans Draft invoiceDraft
    f.state.fulfillment.stock.find(s => s.id === 'stk-bound')!.available = 0;
    f.run({ type: 'order.governance.void', payload: { orderId: draftOrderId, reason: '取消' } });
    expect(f.state.fulfillment.stock.find(s => s.id === 'stk-free')!.reservations![0].releasedAt).toBeTruthy();
    expect(f.state.fulfillment.stockMovements.some(m => m.stockId === 'stk-free' && m.kind === 'release' && m.quantity === 50)).toBe(true);
    expect(f.state.platform.invoiceDrafts.some(d => d.orderId === draftOrderId)).toBe(false);

    // AH2-12: platform.invoice.save must reject voided order
    expect(() => f.run({
      type: 'platform.invoice.save',
      payload: { orderId: draftOrderId, due: '2026-12-30', amount: 100, note: '新草稿' },
    })).toThrow(/已作废/);
  });

  it('AH2-13 [P1]: HR employment service blocks suspending/resigning or transferring away the sole ADMIN-role user even when not in administratorIds', async () => {
    const adminRole = { id: ADMIN_A, code: SYSTEM_ROLE_IDS.ADMIN, name: '管理员', companyId: COMPANY_A };
    const salesRole = { id: SALES_A, code: SYSTEM_ROLE_IDS.SALES, name: '业务员', companyId: COMPANY_A };
    const dept = { id: 'dept-a', companyId: COMPANY_A, status: 'active', parentId: `root@${COMPANY_A}` };
    const makePrisma = () => {
      const tx: any = {
        $queryRaw: vi.fn(async () => []),
        company: { findUnique: vi.fn(async () => ({ id: COMPANY_A, status: 'active', seatLimit: 10, settings: {} })) },
        companyMember: {
          findUnique: vi.fn(async ({ where }: any) => {
            const uid = where.companyId_userId.userId;
            if (uid === 'u-hr') {
              return {
                companyId: COMPANY_A, userId: 'u-hr', status: 'active',
                user: { id: 'u-hr', status: 'active', deletedAt: null, primaryDeptId: 'dept-a', metadata: {}, roles: [{ roleId: ADMIN_A, departmentId: 'dept-a', role: adminRole, department: dept }] },
              };
            }
            return {
              companyId: COMPANY_A, userId: 'u-sole-admin', status: 'active',
              user: { id: 'u-sole-admin', status: 'active', deletedAt: null, primaryDeptId: 'dept-a', metadata: {}, roles: [{ roleId: ADMIN_A, departmentId: 'dept-a', role: adminRole, department: dept }] },
            };
          }),
          count: vi.fn(async () => 0),
          update: vi.fn(async () => ({})),
        },
        employeeProfile: {
          findUnique: vi.fn(async () => ({ id: 'emp-1', companyId: COMPANY_A, userId: 'u-sole-admin', hireDate: '2026-01-01', employmentStatus: 'Regular', deletedAt: null })),
          update: vi.fn(async () => ({})),
        },
        employmentEvent: { findFirst: vi.fn(async () => null), create: vi.fn(async () => ({})) },
        role: { findFirst: vi.fn(async ({ where }: any) => where.id === SALES_A ? salesRole : adminRole) },
        department: { findFirst: vi.fn(async () => dept) },
        userRole: { deleteMany: vi.fn(async () => ({})), create: vi.fn(async () => ({})) },
        userAccount: { update: vi.fn(async () => ({})) },
        teamMember: { updateMany: vi.fn(async () => ({ count: 0 })) },
        team: { updateMany: vi.fn(async () => ({ count: 0 })) },
        auditLog: { create: vi.fn(async () => ({})) },
      };
      return { prisma: { ...tx, $transaction: vi.fn(async (fn: any) => fn(tx)) } as any, tx };
    };

    const { prisma: p1, tx: tx1 } = makePrisma();
    const svc1 = createCompanyEmploymentService(p1, COMPANY_A, 'u-hr', { canAssignJobs: true, actorIsPlatformCompany: true });
    await expect(svc1.recordEmploymentEvent('u-hr', {
      userId: 'u-sole-admin', type: 'Suspend', effectiveDate: '2026-10-15', reason: 'test',
    })).rejects.toMatchObject({ code: 'LAST_OWNER', statusCode: 409 });
    expect(tx1.companyMember.update).not.toHaveBeenCalled();

    const { prisma: p2, tx: tx2 } = makePrisma();
    const svc2 = createCompanyEmploymentService(p2, COMPANY_A, 'u-hr', { canAssignJobs: true, actorIsPlatformCompany: true });
    await expect(svc2.recordEmploymentEvent('u-hr', {
      userId: 'u-sole-admin', type: 'Transfer', effectiveDate: '2026-10-15', toRoleId: SALES_A, toDeptId: 'dept-a', reason: 'test',
    })).rejects.toMatchObject({ code: 'LAST_OWNER', statusCode: 409 });
    expect(tx2.userRole.deleteMany).not.toHaveBeenCalled();
  });

  it('AH2-14 [P2]: scopedTargetViolation checks payload.shippingPlanId (not payload.planId) on fulfillment.shipments.save', () => {
    const f = createFixture();
    const orderA = f.createOrder('cust-a', 'u-buyer', 'SP-A');
    const orderB = f.createOrder('cust-b', 'u-other', 'SP-B');
    const lineB = f.state.orderLines.find(l => l.orderId === orderB)!;
    f.state.fulfillment.shippingPlans = [{
      id: 'plan-b', code: 'PLAN-B', status: 'active', lines: [{ orderId: orderB, lineId: lineB.id, quantity: 100 }],
    } as any];
    const scopeA = { kind: 'scoped' as const, userIds: ['u-buyer'], customerIds: ['cust-a'], actorId: 'u-buyer', departments: ['fabric' as const] };

    expect(scopedTargetViolation(f.state, scopeA, {
      type: 'fulfillment.shipments.save',
      payload: { shippingPlanId: 'plan-b', lines: [{ orderId: orderA, lineId: f.state.orderLines.find(l => l.orderId === orderA)!.id, quantity: 10 }] },
    })).toEqual({ path: 'fulfillment.shippingPlans', id: 'plan-b' });
  });
});
