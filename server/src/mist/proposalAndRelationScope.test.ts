import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import type { TokenPayload } from '../auth/service';
import { SYSTEM_ROLE_IDS } from '../_shared/rolePermissionMatrix';
import * as contract from '../shared/mistWorkspace';
import { MistPrivateFiles } from './files';
import { MistRepository, type MistContract } from './repository';
import { handleMcpMessage, type McpRepository } from './agentMcp';
import type { AgentActor } from './agentDelegation';
import { MemoryMistDatabase, testAuthority } from './__tests__/support';

let root: string;
let db: MemoryMistDatabase;
let auth: ReturnType<typeof testAuthority>;

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), 'mist-w29-scope-'));
  db = new MemoryMistDatabase();
  auth = testAuthority();
});

afterEach(async () => {
  vi.restoreAllMocks();
  await rm(root, { recursive: true, force: true });
});

async function setupCompanyFixture() {
  const companyId = randomUUID();
  const otherCompanyId = randomUUID();
  const files = new MistPrivateFiles(root);
  const rawTx = db.$transaction.bind(db);
  const dbWithRouting = Object.assign(Object.create(Object.getPrototypeOf(db)), db, {
    $transaction: <T>(run: (tx: any) => Promise<T>) =>
      rawTx(tx => {
        if (!tx.userAccount.findFirst) {
          tx.userAccount.findFirst = async () => null;
        }
        if (!tx.userAccount.findUnique) {
          tx.userAccount.findUnique = async () => null;
        }
        const proxiedTx = new Proxy(tx, {
          get(target, prop, receiver) {
            if (prop in target) return Reflect.get(target, prop, receiver);
            return { findMany: async () => [], findFirst: async () => null, findUnique: async () => null };
          },
        });
        return run(proxiedTx);
      }),
  });
  const repo = new MistRepository(
    dbWithRouting,
    contract as MistContract,
    files,
    auth.authorize,
    () => new Date('2026-12-12T04:00:00Z'),
  );
  repo.setPlatformTaskRuntime(() => true);

  const salesPerms = [
    'ai:chat',
    'ai:write:low',
    'ai:write:medium',
    'relations:read',
    'relations:write',
    'orders:read',
    'orders:write',
    'quotations:read',
    'quotations:write',
    'products:read',
    'products:write',
    'suppliers:read',
    'suppliers:write',
    'procurement:read',
    'procurement:write',
    'production:read',
    'production:write',
    'shipments:read',
    'shipments:write',
    'customs:read',
    'customs:write',
    'invoices:read',
    'invoices:write',
    'aftersales:read',
    'aftersales:write',
  ];
  const supervisorPerms = [...salesPerms, 'relations:admin'];
  const adminPerms = [...supervisorPerms, 'users:write', 'users:admin', 'finance:write', 'risk:admin'];

  auth.users.set('admin', { active: true, permissions: [...adminPerms] });
  auth.users.set('sales-a', { active: true, permissions: [...salesPerms] });
  auth.users.set('sales-b', { active: true, permissions: [...salesPerms] });
  auth.users.set('supervisor-a', { active: true, permissions: [...supervisorPerms] });
  auth.users.set('outsider', { active: true, permissions: [...salesPerms] });

  db.accounts.set('admin', { displayName: '管理员', status: 'active' });
  db.accounts.set('sales-a', { displayName: '业务甲', status: 'active' });
  db.accounts.set('sales-b', { displayName: '业务乙', status: 'active' });
  db.accounts.set('supervisor-a', { displayName: '主管甲', status: 'active' });
  db.accounts.set('outsider', { displayName: '他司甲', status: 'active' });

  for (const userId of ['admin', 'sales-a', 'sales-b', 'supervisor-a']) {
    db.companyMembers.push({ companyId, userId, status: 'active' });
  }
  db.companyMembers.push({ companyId: otherCompanyId, userId: 'outsider', status: 'active' });
  db.departments.push({ id: 'dept-1', companyId, parentId: 'company', headId: 'supervisor-a', status: 'active' });
  db.userDepartments.set('supervisor-a', 'dept-1');
  db.userDepartments.set('sales-a', 'dept-1');
  db.userDepartments.set('sales-b', 'dept-1');

  const makeActor = (
    userId: string,
    displayName: string,
    opts: { roleIds?: string[]; roles?: string[]; globalBusinessScope?: boolean; cid?: string; departmentIds?: string[]; isDepartmentHead?: boolean } = {},
  ): TokenPayload => ({
    userId,
    displayName,
    companyId: opts.cid ?? companyId,
    roles: (opts.roles ?? []) as any,
    roleIds: opts.roleIds ?? [SYSTEM_ROLE_IDS.SALES],
    departmentIds: opts.departmentIds ?? [],
    permissions: [...(auth.users.get(userId)?.permissions ?? [])],
    authorizationLoaded: true,
    credentialVersion: 'cv-1',
    ...(opts.globalBusinessScope ? { globalBusinessScope: true } : {}),
    ...(opts.isDepartmentHead ? { isDepartmentHead: true } : {}),
  } as TokenPayload);

  const admin = makeActor('admin', '管理员', { roles: ['owner'], roleIds: [SYSTEM_ROLE_IDS.ADMIN], globalBusinessScope: true });
  const salesA = makeActor('sales-a', '业务甲', { departmentIds: ['dept-1'] });
  const salesB = makeActor('sales-b', '业务乙', { departmentIds: ['dept-1'] });
  const supervisorA = makeActor('supervisor-a', '主管甲', { roleIds: [SYSTEM_ROLE_IDS.MANAGER], departmentIds: ['dept-1'], isDepartmentHead: true });
  const outsider = makeActor('outsider', '他司甲', { cid: otherCompanyId });

  const ws = await repo.create(admin, { name: '测试公司', seed: 'empty' }, true);
  const wid = ws.id;

  const exec = async (actor: TokenPayload, type: string, payload: Record<string, unknown>) => {
    const rev = db.workspaces.get(wid)!.revision;
    return repo.execute(actor, wid, { requestId: randomUUID(), expectedRevision: rev, command: { type, payload } as any });
  };

  // Seed customerA (sales-a) and customerB (sales-b), plus a pure supplier and a non-customer partner relation
  const custARes = await exec(admin, 'market.customer.create', {
    input: { code: 'CUS-A', name: '甲客户', country: 'US', city: 'NY', industry: '服装', ownerId: 'sales-a', grade: '', currency: 'USD', terms: 'T/T', incoterm: 'FOB', categories: '成衣', creditLimit: 0, since: '2026-01-01' },
  });
  const custBRes = await exec(admin, 'market.customer.create', {
    input: { code: 'CUS-B', name: '乙客户', country: 'GB', city: 'London', industry: '服装', ownerId: 'sales-b', grade: '', currency: 'USD', terms: 'T/T', incoterm: 'FOB', categories: '成衣', creditLimit: 0, since: '2026-01-01' },
  });
  const customerAId = String(custARes.receipt.result.customerId);
  const relationAId = String(custARes.receipt.result.relationId);
  const customerBId = String(custBRes.receipt.result.customerId);
  const relationBId = String(custBRes.receipt.result.relationId);

  const sup1Res = await exec(admin, 'market.supplier.save', {
    input: { code: 'SUP-1', name: '第一成衣厂', type: '成衣加工', country: 'CN', address: '杭州', capabilities: '大衣', capacity: 5000, capacityUnit: '件/月', leadDays: 30, fileIds: [], note: '' },
  });
  const sup2Res = await exec(admin, 'market.supplier.save', {
    input: { code: 'SUP-2', name: '第二成衣厂', type: '成衣加工', country: 'CN', address: '苏州', capabilities: '风衣', capacity: 5000, capacityUnit: '件/月', leadDays: 30, fileIds: [], note: '' },
  });
  const supplier1Id = String(sup1Res.receipt.result.id);
  const supplier2Id = String(sup2Res.receipt.result.id);

  const partnerRes = await exec(admin, 'market.relation.save', {
    input: { name: '独立检验合作方', category: 'Partner', customerId: '', supplierId: '', country: 'CN', address: '上海', aliases: [], fileIds: [], note: '' },
  });
  const partnerRelationId = String(partnerRes.receipt.result.id);

  const state = db.workspaces.get(wid)!.state as contract.MistState;
  const supplier1RelationId = state.market.relations.find(r => r.supplierId === supplier1Id)!.id;
  const supplier2RelationId = state.market.relations.find(r => r.supplierId === supplier2Id)!.id;

  // Seed salesB's own house-style development (customerId='') + version + shared company product pointing to salesB's dev/version
  const devBId = 'dev-b-1';
  const versionBId = 'ver-b-1';
  state.devs.push({
    id: devBId,
    code: 'DEV-B-001',
    name: '乙组自主羊毛大衣开发',
    customerId: '',
    customer: '',
    ownerId: 'sales-b',
    owner: '业务乙',
    img: 'coat',
    stage: 'confirmed',
    status: 'active',
    versionIds: [versionBId],
    values: { domain: 'garment', season: 'AW26', style: 'ST-B1', category: '大衣', color: '黑', customer: '', targetUnit: '件', targetCurrency: 'USD' },
    createdAt: '2026-10-01T00:00:00Z',
    updatedAt: '2026-10-01T00:00:00Z',
  } as any);
  state.versions.push({
    id: versionBId,
    devId: devBId,
    label: 'V1',
    size: 'M',
    fabric: '100% 羊毛',
    fileIds: [],
    status: 'confirmed',
    qc: { result: 'pass', at: '2026-10-01T00:00:00Z', actor: 'QC' },
    confirmations: [{ id: 'conf-b-1', result: 'approved', at: '2026-10-01T00:00:00Z', actor: '业务乙', note: '核准' }],
    createdAt: '2026-10-01T00:00:00Z',
  } as any);
  const sharedProductId = 'prod-shared-from-b';
  state.market.products.push({
    id: sharedProductId,
    sku: 'SKU-SHARED-001',
    name: '公司共享羊毛大衣',
    category: 'garment',
    status: 'active',
    season: 'AW26',
    supplierId: supplier1Id,
    supplierCode: 'F-01',
    composition: '100% 羊毛',
    specification: 'S-XL',
    color: '黑',
    unit: '件',
    cost: '25',
    currency: 'USD',
    sourceDevId: devBId,
    sourceVersionId: versionBId,
    fileIds: [],
    note: '',
    createdAt: '2026-10-02T00:00:00Z',
    updatedAt: '2026-10-02T00:00:00Z',
  });

  // Seed orderA (sales-a) and orderB (sales-b)
  const orderAId = 'ord-a-1';
  const orderBId = 'ord-b-1';
  state.orders.push(
    {
      id: orderAId,
      code: 'SO-A-001',
      type: 'garment',
      customerId: customerAId,
      customer: '甲客户',
      season: 'AW26',
      lines: 1,
      qty: 100,
      amount: 5000,
      currency: 'USD',
      due: '2027-02-01',
      progress: 0,
      state: '待提交',
      tone: 'neutral',
      owner: '业务甲',
      ownerId: 'sales-a',
      img: 'coat',
      checklist: [],
      handoffAt: null,
      governance: {
        status: 'draft',
        contract: { kind: 'external', poNumber: 'PO-A1', confirmationFileIds: [], internalPurpose: '', receiver: '', paymentMethod: 'TT', depositPercent: 30, paymentNote: '', incoterm: 'FOB', deliveryPlace: '上海' },
        rounds: [],
      },
      createdAt: '2026-10-05T00:00:00Z',
      updatedAt: '2026-10-05T00:00:00Z',
    } as any,
    {
      id: orderBId,
      code: 'SO-B-001',
      type: 'garment',
      customerId: customerBId,
      customer: '乙客户',
      season: 'AW26',
      lines: 1,
      qty: 200,
      amount: 10000,
      currency: 'USD',
      due: '2027-02-01',
      progress: 0,
      state: '执行中',
      tone: 'neutral',
      owner: '业务乙',
      ownerId: 'sales-b',
      img: 'coat',
      checklist: [],
      handoffAt: null,
      createdAt: '2026-10-05T00:00:00Z',
      updatedAt: '2026-10-05T00:00:00Z',
    } as any,
  );
  state.orderLines.push(
    { id: 'line-a-1', orderId: orderAId, name: '甲大衣', style: 'ST-A1', img: 'coat', qty: 100, unit: '件', price: 50, made: 0, qc: 0 } as any,
    { id: 'line-b-1', orderId: orderBId, name: '乙大衣', style: 'ST-B1', img: 'coat', qty: 200, unit: '件', price: 50, made: 0, qc: 0 } as any,
  );

  // Seed quotationB, purchaseB, creditB, partialShipment (mixed orderA + orderB), and invoices for statement scope check
  const quotationBId = 'quote-b-1';
  state.market.quotations.push({
    id: quotationBId,
    code: 'QT-B-001',
    customerId: customerBId,
    currency: 'USD',
    season: 'AW26',
    validUntil: '2027-03-01',
    deliveryTerms: 'FOB',
    paymentTerms: 'T/T',
    status: 'Draft',
    lines: [],
    total: '0',
    deliveryEvidence: '',
    responseEvidence: '',
    approval: null,
    convertedOrderId: null,
    fileIds: [],
    note: '',
    createdAt: '2026-10-05T00:00:00Z',
    updatedAt: '2026-10-05T00:00:00Z',
  });
  const purchaseBId = 'po-b-1';
  state.fulfillment.purchases.push({
    id: purchaseBId,
    code: 'PO-B-001',
    orderId: orderBId,
    lineId: 'line-b-1',
    supplierId: supplier1Id,
    supplier: '第一成衣厂',
    state: 'draft',
    items: [],
    currency: 'CNY',
    amount: 1000,
    fileIds: [],
    note: '',
    createdAt: '2026-10-05T00:00:00Z',
    updatedAt: '2026-10-05T00:00:00Z',
  } as any);
  const creditBId = 'credit-b-1';
  state.platform!.credits.push({
    id: creditBId,
    code: 'CN-B-001',
    orderId: orderBId,
    customerId: customerBId,
    currency: 'USD',
    amount: 500,
    status: 'approved',
    versions: [{ id: 'cv-b-1', amount: 500 }],
  } as any);
  const partialShipmentId = 'shp-mixed-1';
  state.fulfillment.shipments.push({
    id: partialShipmentId,
    code: 'SHP-MIX-001',
    customerId: customerAId,
    customer: '甲客户',
    domain: 'garment',
    consignee: 'Buyer',
    mode: 'sea',
    portOfLoading: 'Shanghai',
    portOfDischarge: 'NY',
    incoterm: 'FOB',
    plannedDate: '2027-02-10',
    booking: 'BK-1',
    lines: [
      { lineId: 'line-a-1', orderId: orderAId, quantity: 50, factoryConfirmedAt: '', sources: [{ kind: 'factory', quantity: 50 }] },
      { lineId: 'line-b-1', orderId: orderBId, quantity: 50, factoryConfirmedAt: '', sources: [{ kind: 'factory', quantity: 50 }] },
    ],
    note: '',
    fileIds: [],
    state: 'preparing',
    requestedBy: '业务甲',
    requesterId: 'sales-a',
    createdAt: '2026-10-06T00:00:00Z',
  } as any);

  // Invoice under customerA belonging to sales-a, and a second customer with mixed ownership (order owned by sales-b!)
  state.invoices.push(
    { id: 'inv-a-1', code: 'CI-A-001', orderId: orderAId, order: 'SO-A-001', customer: '甲客户', due: '2027-03-01', amount: 5000, open: 5000, currency: 'USD' },
    { id: 'inv-b-1', code: 'CI-B-001', orderId: orderBId, order: 'SO-B-001', customer: '乙客户', due: '2027-03-01', amount: 10000, open: 10000, currency: 'USD' },
  );

  // Agent actor for salesA (operate mode)
  const salesAAgent: AgentActor = {
    ...salesA,
    actorKind: 'agent',
    agentSessionId: 'agent-session-a',
    agentMode: 'operate',
    agentWorkspaceId: wid,
  };

  const mcpCall = async (actor: AgentActor, name: string, args: Record<string, unknown>) => {
    const res: any = await handleMcpMessage(
      repo as unknown as McpRepository,
      actor,
      { jsonrpc: '2.0', id: randomUUID(), method: 'tools/call', params: { name, arguments: { workspaceId: wid, ...args } } },
      (err: any) => String(err?.message ?? '操作未完成'),
    );
    return res.result;
  };

  return {
    companyId,
    otherCompanyId,
    repo,
    wid,
    admin,
    salesA,
    salesB,
    supervisorA,
    outsider,
    salesAAgent,
    customerAId,
    relationAId,
    customerBId,
    relationBId,
    supplier1Id,
    supplier2Id,
    supplier1RelationId,
    supplier2RelationId,
    partnerRelationId,
    devBId,
    versionBId,
    sharedProductId,
    orderAId,
    orderBId,
    quotationBId,
    purchaseBId,
    creditBId,
    partialShipmentId,
    exec,
    mcpCall,
  };
}

describe('Wave 29 Track 1 P0-1: 仓储层客户/关系横向越权封堵', () => {
  it('拦截受限业务员冒用他人名义 market.customer.create 与 market.import(kind=customer)，并放行本人与 relations:admin 主管', async () => {
    const f = await setupCompanyFixture();

    // 1. market.customer.create specifying sales-b -> 403
    await expect(
      f.exec(f.salesA, 'market.customer.create', {
        input: { code: 'CUS-FORGE', name: '冒建客户', country: 'US', city: '', industry: '服装', ownerId: 'sales-b', grade: '', currency: 'USD', terms: '', incoterm: 'FOB', categories: '', creditLimit: 0, since: '2026-10-01' },
      }),
    ).rejects.toMatchObject({ status: 403, code: 'FORBIDDEN', message: '只能将本人或可管理范围内的成员设为客户负责人' });

    // Also blocked when wrapped in agent.proposal.create
    await expect(
      f.exec(f.salesAAgent, 'agent.proposal.create', {
        command: {
          type: 'market.customer.create',
          payload: { input: { code: 'CUS-FORGE-AI', name: 'AI冒建客户', country: 'US', city: '', industry: '服装', ownerId: 'sales-b', grade: '', currency: 'USD', terms: '', incoterm: 'FOB', categories: '', creditLimit: 0, since: '2026-10-01' } },
        },
        summary: ['冒建客户提议'],
      }),
    ).rejects.toMatchObject({ status: 403, code: 'FORBIDDEN' });

    // 2. market.import(kind='customer') specifying sales-b by ID or display name (with contact) -> 403, 0 written
    const beforeCustomers = db.workspaces.get(f.wid)!.state.customers.length;
    const beforeContacts = db.workspaces.get(f.wid)!.state.contacts.length;
    for (const ownerVal of ['sales-b', '业务乙', 'outsider']) {
      await expect(
        f.exec(f.salesA, 'market.import', {
          kind: 'customer',
          rows: [{ code: `IMP-${ownerVal}`, name: '导入冒建客', currency: 'USD', owner: ownerVal, contactName: '越权联系人', contactEmail: 'x@example.com' }],
        }),
      ).rejects.toMatchObject({ status: 403, code: 'FORBIDDEN' });
    }
    // Attempting to collide with sales-b's existing customer code -> 404
    await expect(
      f.exec(f.salesA, 'market.import', {
        kind: 'customer',
        rows: [{ code: 'CUS-B', name: '尝试覆盖乙客户', currency: 'USD', owner: '', contactName: '撞码联系人' }],
      }),
    ).rejects.toMatchObject({ status: 404, code: 'NOT_FOUND' });
    expect(db.workspaces.get(f.wid)!.state.customers).toHaveLength(beforeCustomers);
    expect(db.workspaces.get(f.wid)!.state.contacts).toHaveLength(beforeContacts);

    // 3. Own ownerId / empty owner / own display name succeed
    const ownCreated = await f.exec(f.salesA, 'market.customer.create', {
      input: { code: 'CUS-A2', name: '甲自建客户', country: 'US', city: '', industry: '服装', ownerId: 'sales-a', grade: '', currency: 'USD', terms: '', incoterm: 'FOB', categories: '', creditLimit: 0, since: '2026-10-01' },
    });
    expect(ownCreated.receipt.result.customerId).toBeTruthy();

    const ownImported = await f.exec(f.salesA, 'market.import', {
      kind: 'customer',
      rows: [
        { code: 'CUS-IMP-1', name: '甲导入1', currency: 'USD', owner: '', contactName: 'Alice', contactEmail: 'alice@example.com' },
        { code: 'CUS-IMP-2', name: '甲导入2', currency: 'USD', owner: '业务甲', contactName: 'Bob', contactPhone: '13800000000' },
      ],
    });
    expect(ownImported.receipt.result.imported).toBe(2);

    // 4. Supervisor with relations:admin can assign to sales-b
    const supCreated = await f.exec(f.supervisorA, 'market.customer.create', {
      input: { code: 'CUS-SUP-B', name: '主管指派乙客户', country: 'GB', city: '', industry: '服装', ownerId: 'sales-b', grade: '', currency: 'USD', terms: '', incoterm: 'FOB', categories: '', creditLimit: 0, since: '2026-10-01' },
    });
    expect(supCreated.receipt.result.customerId).toBeTruthy();
  });

  it('拦截受限业务员对他人客户关系的 save/status/linkSupplier/linkCustomer/unlinkSupplier/screening 及 attachment.set(relation)，但不误拦纯供应商与本人客户关系', async () => {
    const f = await setupCompanyFixture();

    // Create a file owned by salesA to test market.attachment.set
    const uploaded = await f.repo.upload(
      f.salesA,
      f.wid,
      { requestId: randomUUID(), expectedRevision: db.workspaces.get(f.wid)!.revision },
      { bytes: Buffer.from('relation attachment'), name: 'rel.txt', mimeType: 'text/plain' },
    );
    const fileId = uploaded.receipt.result.id as string;

    // 1. All 7 cross-owner relation commands blocked (404) for salesA
    await expect(
      f.exec(f.salesA, 'market.relation.save', {
        id: f.relationBId,
        input: { name: '篡改乙客户', category: 'Customer', customerId: f.customerBId, supplierId: '', country: 'GB', address: '', aliases: ['恶意别名'], fileIds: [], note: '篡改' },
      }),
    ).rejects.toMatchObject({ status: 404, code: 'NOT_FOUND' });

    await expect(
      f.exec(f.salesA, 'market.relation.save', {
        input: { name: '另建乙客户关系', category: 'Customer', customerId: f.customerBId, supplierId: '', country: 'GB', address: '', aliases: [], fileIds: [], note: '' },
      }),
    ).rejects.toMatchObject({ status: 404, code: 'NOT_FOUND' });

    await expect(
      f.exec(f.salesA, 'market.relation.status', { id: f.relationBId, status: 'archived' }),
    ).rejects.toMatchObject({ status: 404, code: 'NOT_FOUND' });

    await expect(
      f.exec(f.salesA, 'market.relation.linkSupplier', { id: f.relationBId, supplierId: f.supplier1Id }),
    ).rejects.toMatchObject({ status: 404, code: 'NOT_FOUND' });

    await expect(
      f.exec(f.salesA, 'market.relation.linkCustomer', { id: f.supplier1RelationId, customerId: f.customerBId }),
    ).rejects.toMatchObject({ status: 404, code: 'NOT_FOUND' });

    await expect(
      f.exec(f.salesA, 'market.relation.screening', {
        id: f.relationBId, kind: 'sanctions', result: 'hit', basis: '恶意伪造命中', screenedOn: '2026-12-10', nextReview: '2027-12-10', fileIds: [],
      }),
    ).rejects.toMatchObject({ status: 404, code: 'NOT_FOUND' });

    await expect(
      f.exec(f.salesA, 'market.attachment.set', { kind: 'relation', id: f.relationBId, fileIds: [fileId] }),
    ).rejects.toMatchObject({ status: 404, code: 'NOT_FOUND' });

    // Admin links supplier2 to relationB -> salesA tries unlinkSupplier -> 404
    await f.exec(f.admin, 'market.relation.linkSupplier', { id: f.relationBId, supplierId: f.supplier2Id });
    await expect(
      f.exec(f.salesA, 'market.relation.unlinkSupplier', { id: f.relationBId, reason: '越权拆分' }),
    ).rejects.toMatchObject({ status: 404, code: 'NOT_FOUND' });
    // Also blocked when wrapped in agent.proposal.create
    await expect(
      f.exec(f.salesAAgent, 'agent.proposal.create', {
        command: { type: 'market.relation.screening', payload: { id: f.relationBId, kind: 'sanctions', result: 'hit', basis: 'AI伪造', screenedOn: '2026-12-10', nextReview: '2027-12-10', fileIds: [] } },
        summary: ['越权筛查提议'],
      }),
    ).rejects.toMatchObject({ status: 404, code: 'NOT_FOUND' });

    // 2. Non-customer relations (pure supplier & partner) MUST NOT be falsely blocked for salesA
    await f.exec(f.salesA, 'market.relation.save', {
      id: f.partnerRelationId,
      input: { name: '独立检验合作方', category: 'Partner', customerId: '', supplierId: '', country: 'CN', address: '上海浦东', aliases: ['检验方'], fileIds: [], note: '合作备注' },
    });
    await f.exec(f.salesA, 'market.relation.screening', {
      id: f.supplier1RelationId, kind: 'annual', result: 'clear', basis: '常规年检无异常', screenedOn: '2026-12-10', nextReview: '2027-12-10', fileIds: [],
    });
    await f.exec(f.salesA, 'market.attachment.set', { kind: 'relation', id: f.supplier1RelationId, fileIds: [fileId] });
    await f.exec(f.salesA, 'market.relation.status', { id: f.partnerRelationId, status: 'archived' });

    // 3. Own customer relation (relationA) works for salesA
    await f.exec(f.salesA, 'market.relation.save', {
      id: f.relationAId,
      input: { name: '甲客户', category: 'Customer', customerId: f.customerAId, supplierId: '', country: 'US', address: 'NY', aliases: ['A-Corp'], fileIds: [], note: '本人客户备注' },
    });
    await f.exec(f.salesA, 'market.relation.linkSupplier', { id: f.relationAId, supplierId: f.supplier1Id });
    await f.exec(f.salesA, 'market.relation.unlinkSupplier', { id: f.relationAId, reason: '测试拆分本人客户供应商身份' });
    await f.exec(f.salesA, 'market.attachment.set', { kind: 'relation', id: f.relationAId, fileIds: [fileId] });

    // 4. Supervisor with relations:admin can maintain relationB
    await f.exec(f.supervisorA, 'market.relation.screening', {
      id: f.relationBId, kind: 'annual', result: 'clear', basis: '主管年度复核', screenedOn: '2026-12-10', nextReview: '2027-12-10', fileIds: [],
    });
  });
});

describe('Wave 29 Track 1 P0-2: agent.proposal.create 统一解包（共享产品入队修复 + 文件生成类前置门禁）', () => {
  it('受限业务员经 MCP bambook_execute 提交引用共享产品库（含他组 sourceDevId/sourceVersionId）的 market.quotation.save / order.create / order.governance.saveDraft 不再入队 404', async () => {
    const f = await setupCompanyFixture();

    // 1. market.quotation.save referencing sharedProduct (whose sourceDevId/sourceVersionId belong to sales-b)
    const quoteCmd = {
      type: 'market.quotation.save',
      payload: {
        input: {
          customerId: f.customerAId,
          currency: 'USD',
          season: 'AW26',
          validUntil: '2027-03-01',
          deliveryTerms: 'FOB 上海',
          paymentTerms: 'T/T 30%',
          fileIds: [],
          note: '引用公司共享产品库报价',
          lines: [{
            productId: f.sharedProductId,
            sourceDevId: f.devBId,
            sourceVersionId: f.versionBId,
            name: '公司共享羊毛大衣',
            style: 'ST-B1',
            specification: 'S-XL',
            qty: '100',
            unit: '件',
            price: '45.00',
            cost: '',
          }],
        },
      },
    };
    const quotePreview = await f.mcpCall(f.salesAAgent, 'bambook_preview', { command: quoteCmd });
    expect(quotePreview.isError, JSON.stringify(quotePreview)).toBeUndefined();
    const quoteExec = await f.mcpCall(f.salesAAgent, 'bambook_execute', { requestId: 'q-shared-1', command: quoteCmd });
    expect(quoteExec.isError, JSON.stringify(quoteExec)).toBeUndefined();
    expect(quoteExec.structuredContent).toMatchObject({ status: 'awaiting_confirmation' });

    // Human confirms the proposal -> succeeds
    const quoteProposalId = String(quoteExec.structuredContent.receipt.result.id);
    const confirmed = await f.exec(f.salesA, 'agent.proposal.confirm', { id: quoteProposalId });
    expect(confirmed.workspace.state.market.quotations.some(q => q.customerId === f.customerAId)).toBe(true);

    // 2. order.create referencing sharedProduct (with sales-b's sourceDevId/sourceVersionId)
    const orderCmd = {
      type: 'order.create',
      payload: {
        type: 'garment',
        customerId: f.customerAId,
        season: 'AW26',
        currency: 'USD',
        due: '2027-04-01',
        ownerId: 'sales-a',
        lines: [{
          name: '公司共享羊毛大衣',
          style: 'ST-B1',
          img: 'coat',
          qty: 80,
          unit: '件',
          price: 45,
          sourceProductId: f.sharedProductId,
          sourceDevId: f.devBId,
          sourceVersionId: f.versionBId,
        }],
      },
    };
    const orderPreview = await f.mcpCall(f.salesAAgent, 'bambook_preview', { command: orderCmd });
    expect(orderPreview.isError, JSON.stringify(orderPreview)).toBeUndefined();
    const orderExec = await f.mcpCall(f.salesAAgent, 'bambook_execute', { requestId: 'ord-shared-1', command: orderCmd });
    expect(orderExec.isError, JSON.stringify(orderExec)).toBeUndefined();
    expect(orderExec.structuredContent).toMatchObject({ status: 'awaiting_confirmation' });
    // Human confirms order.create proposal -> succeeds!
    const orderProposalId = String(orderExec.structuredContent.receipt.result.id);
    const confirmedOrder = await f.exec(f.salesA, 'agent.proposal.confirm', { id: orderProposalId });
    expect(confirmedOrder.receipt.result.orderId).toBeTruthy();

    // 3. order.governance.saveDraft referencing sharedProduct on own draft order
    const draftCmd = {
      type: 'order.governance.saveDraft',
      payload: {
        orderId: f.orderAId,
        input: {
          kind: 'external',
          poNumber: 'PO-A1',
          confirmationFileIds: [],
          internalPurpose: '',
          receiver: '',
          paymentMethod: 'TT',
          depositPercent: 30,
          paymentNote: 'T/T 30% 定金',
          incoterm: 'FOB',
          deliveryPlace: '上海',
        },
        lines: [{
          id: 'line-a-1',
          name: '公司共享羊毛大衣',
          style: 'ST-B1',
          img: 'coat',
          qty: 100,
          unit: '件',
          price: 45,
          sourceProductId: f.sharedProductId,
          sourceDevId: f.devBId,
          sourceVersionId: f.versionBId,
        }],
      },
    };
    const draftPreview = await f.mcpCall(f.salesAAgent, 'bambook_preview', { command: draftCmd });
    expect(draftPreview.isError, JSON.stringify(draftPreview)).toBeUndefined();
    const draftExec = await f.mcpCall(f.salesAAgent, 'bambook_execute', { requestId: 'draft-shared-1', command: draftCmd });
    expect(draftExec.isError, JSON.stringify(draftExec)).toBeUndefined();
    expect(draftExec.structuredContent).toMatchObject({ status: 'awaiting_confirmation' });
    // Revoking products:read hides the sharedProduct proposal and blocks confirmation
    const draftProposalId = String(draftExec.structuredContent.receipt.result.id);
    const origPerms = [...auth.users.get('sales-a')!.permissions];
    auth.users.get('sales-a')!.permissions = origPerms.filter(p => p !== 'products:read');
    await expect(f.exec(f.salesA, 'agent.proposal.confirm', { id: draftProposalId })).rejects.toMatchObject({ status: 409 });
    auth.users.get('sales-a')!.permissions = origPerms;
    // Restoring products:read lets human confirm successfully
    await f.exec(f.salesA, 'agent.proposal.confirm', { id: draftProposalId });

    // 4. Negative check: referencing devBId directly WITHOUT matching sharedProduct is STILL blocked (404)
    const rawDevCmd = {
      type: 'order.create',
      payload: {
        type: 'garment',
        customerId: f.customerAId,
        season: 'AW26',
        currency: 'USD',
        due: '2027-04-01',
        ownerId: 'sales-a',
        lines: [{
          name: '直接越权引用他人开发案',
          style: 'ST-B1',
          img: 'coat',
          qty: 50,
          unit: '件',
          price: 45,
          sourceDevId: f.devBId,
          sourceVersionId: f.versionBId,
        }],
      },
    };
    const rawDevExec = await f.mcpCall(f.salesAAgent, 'bambook_execute', { requestId: 'ord-raw-dev-1', command: rawDevCmd });
    expect(rawDevExec.isError).toBe(true);
    expect(rawDevExec.content[0].text).toContain('业务范围内');
  });

  it('封堵 FILE_PRODUCING_COMMANDS 跳过预览时的越权入队（对账单/报价单/采购合同/贷项/PI/混装出运单据/印章），并放行本范围内合法生成提议', async () => {
    const f = await setupCompanyFixture();
    const beforeProposals = (db.workspaces.get(f.wid)!.state.agentProposals ?? []).length;
    const beforeFiles = db.workspaces.get(f.wid)!.state.files.length;

    // 1. finance.statement.generate for customerB (invoices outside salesA's scope) -> 403 at enqueue
    const badStmt = await f.mcpCall(f.salesAAgent, 'bambook_execute', {
      requestId: 'stmt-b-1',
      command: { type: 'finance.statement.generate', payload: { customerId: f.customerBId } },
    });
    expect(badStmt.isError).toBe(true);
    expect(badStmt.content[0].text).toContain('对账单包含当前范围外的业务');

    // 2. market.quotation.document targeting quotationB -> 404 at enqueue
    const badQuoteDoc = await f.mcpCall(f.salesAAgent, 'bambook_execute', {
      requestId: 'qdoc-b-1',
      command: { type: 'market.quotation.document', payload: { id: f.quotationBId, draft: true } },
    });
    expect(badQuoteDoc.isError).toBe(true);
    expect(badQuoteDoc.content[0].text).toContain('业务范围内');

    // 3. fulfillment.procurement.document targeting purchaseB -> 404 at enqueue
    const badPoDoc = await f.mcpCall(f.salesAAgent, 'bambook_execute', {
      requestId: 'podoc-b-1',
      command: { type: 'fulfillment.procurement.document', payload: { id: f.purchaseBId } },
    });
    expect(badPoDoc.isError).toBe(true);
    expect(badPoDoc.content[0].text).toContain('业务范围内');

    // 4. platform.credit.issue targeting creditB -> 404 at enqueue
    const badCredit = await f.mcpCall(f.salesAAgent, 'bambook_execute', {
      requestId: 'credit-b-1',
      command: { type: 'platform.credit.issue', payload: { creditId: f.creditBId, versionId: 'cv-b-1' } },
    });
    expect(badCredit.isError).toBe(true);
    expect(badCredit.content[0].text).toContain('业务范围内');

    // 5. order.document.generate targeting orderB -> 404 at enqueue
    const badOrderDoc = await f.mcpCall(f.salesAAgent, 'bambook_execute', {
      requestId: 'odoc-b-1',
      command: { type: 'order.document.generate', payload: { orderId: f.orderBId, kind: 'PI' } },
    });
    expect(badOrderDoc.isError).toBe(true);
    expect(badOrderDoc.content[0].text).toContain('业务范围内');

    // 6. order.document.generate targeting own orderA WITH sealId -> 403 Agent 不能使用印章
    const sealedOrderDoc = await f.mcpCall(f.salesAAgent, 'bambook_execute', {
      requestId: 'odoc-seal-1',
      command: { type: 'order.document.generate', payload: { orderId: f.orderAId, kind: 'PI', sealId: 'seal-1', sealReason: '盖章' } },
    });
    expect(sealedOrderDoc.isError).toBe(true);
    expect(sealedOrderDoc.content[0].text).toContain('印章');

    // 7. fulfillment.documents.generate targeting partial shipment (orderA + orderB) -> 404 at enqueue
    const badShipDoc = await f.mcpCall(f.salesAAgent, 'bambook_execute', {
      requestId: 'sdoc-mix-1',
      command: { type: 'fulfillment.documents.generate', payload: { shipmentId: f.partialShipmentId, type: 'CI' } },
    });
    expect(badShipDoc.isError).toBe(true);
    expect(badShipDoc.content[0].text).toContain('业务范围内');

    // 8. agent.proposal.create wrapping market.contact.save on customerB -> 404 at enqueue
    await expect(
      f.exec(f.salesAAgent, 'agent.proposal.create', {
        command: { type: 'market.contact.save', payload: { kind: 'customer', parentId: f.customerBId, name: '越权联系人', role: '', email: '', phone: '', primary: false } },
        summary: ['越权联系人提议'],
      }),
    ).rejects.toMatchObject({ status: 404, code: 'NOT_FOUND' });

    expect((db.workspaces.get(f.wid)!.state.agentProposals ?? []).length).toBe(beforeProposals);
    expect(db.workspaces.get(f.wid)!.state.files).toHaveLength(beforeFiles);

    // 9. Authorized finance.statement.generate for customerA (all invoices in salesA's scope) -> enqueued, 0 files rendered prematurely
    const okStmt = await f.mcpCall(f.salesAAgent, 'bambook_execute', {
      requestId: 'stmt-a-1',
      command: { type: 'finance.statement.generate', payload: { customerId: f.customerAId } },
    });
    expect(okStmt.isError).toBeUndefined();
    expect(okStmt.structuredContent).toMatchObject({ status: 'awaiting_confirmation' });
    expect(db.workspaces.get(f.wid)!.state.files).toHaveLength(beforeFiles);
  });
});

describe('Wave 29 Track 1 P1-1A: 平台任务控制面零整库 JSONB 读取与安全等价性', () => {
  const makeServiceCred = (wid: string, id: string, secret: string) => `bms1_${wid}_${id}_${secret}`;
  const makeTaskCred = (wid: string, taskId: string, runId: string, nonce: string) => `bmt1_${wid}_${taskId}_${runId}_${nonce.replace(/-/g, '').padEnd(43, 'a').slice(0, 43)}`;

  it('公司模式下 assertPlatformTaskActive / pulse / savePlan / ack / dailyRoom / park / release 全部走轻量 taskAccess，0 次整库 own 读取且严格保留权限/租户/租约拦截', async () => {
    const f = await setupCompanyFixture();

    const task = await f.repo.assignPersonalAgentTask(
      f.salesA,
      f.wid,
      { requestId: randomUUID(), name: '控制面减负测试', instructions: '查询订单进度' },
      makeServiceCred,
    );
    const jobs = await f.repo.duePlatformTasks(Date.now(), 5);
    const job = jobs.find(j => j.taskId === task.id)!;
    expect(job).toBeTruthy();

    f.repo.setPlatformTaskRuntime(
      () => true,
      async actor => ({ ...actor, companyId: f.companyId, credentialVersion: 'cv-1', roleIds: [SYSTEM_ROLE_IDS.SALES], authorizationLoaded: true }),
    );
    const workerActor = (await f.repo.claimPlatformTask(job, 'worker-1', makeTaskCred))!;
    expect(workerActor).toBeTruthy();

    const ownSpy = vi.spyOn(f.repo as any, 'own');
    const accessViewSpy = vi.spyOn(f.repo as any, 'accessView');

    // All control-plane calls run with ZERO full-workspace own() / accessView() calls
    await f.repo.assertPlatformTaskActive(workerActor);
    await f.repo.pulsePlatformTask(workerActor);
    expect(await f.repo.platformTaskDailyRoom(workerActor)).toBe(true);
    const step = await f.repo.savePlatformTaskPlan(workerActor, { name: 'bambook_commands', arguments: {} });
    await f.repo.acknowledgePlatformTaskStep(workerActor, step.id, { commands: [] });
    const batch = await f.repo.savePlatformTaskPlanBatch(workerActor, [
      { name: 'bambook_commands', arguments: { prefix: 'order.' } },
      { name: 'bambook_manual', arguments: { query: '订单' } },
    ]);
    await f.repo.acknowledgePlatformTaskStepBatch(workerActor, [
      { id: batch[0].id, result: { commands: [] } },
      { id: batch[1].id, result: { guides: [] } },
    ]);
    await f.repo.platformTaskReadRequirements(workerActor, { lightweight: true });

    expect(ownSpy).not.toHaveBeenCalled();
    expect(accessViewSpy).not.toHaveBeenCalled();

    // Security equivalence checks:
    // 1. Cross-tenant actor rejected 404
    await expect(
      f.repo.pulsePlatformTask({ ...workerActor, companyId: f.otherCompanyId }),
    ).rejects.toMatchObject({ status: 404 });

    // 2. Revoking ai:chat rejects 403
    const savedPerms = [...auth.users.get('sales-a')!.permissions];
    auth.users.get('sales-a')!.permissions = savedPerms.filter(p => p !== 'ai:chat');
    await expect(f.repo.pulsePlatformTask(workerActor)).rejects.toMatchObject({ status: 403 });

    // 3. Shrinking task ceiling scope (removing orders:read) rejects 403
    auth.users.get('sales-a')!.permissions = ['ai:chat'];
    await expect(f.repo.savePlatformTaskPlan(workerActor, { name: 'bambook_commands', arguments: {} })).rejects.toMatchObject({ status: 403 });
    auth.users.get('sales-a')!.permissions = savedPerms;

    // 4. Release platform task also uses zero own() calls
    await f.repo.releasePlatformTask(workerActor);
    expect(ownSpy).not.toHaveBeenCalled();
  });

  it('W177: authorizes sensitive:profit upfront in authorizeCompoundCommand for direct and wrapped internalSupply.markupPercent', async () => {
    const f = await setupCompanyFixture();
    const { companyId, repo, salesA } = f;
    const baseInput = {
      kind: 'internal',
      poNumber: '',
      confirmationFileIds: [],
      internalPurpose: '大货备料',
      receiver: '成衣 / 接收人',
      paymentMethod: 'OTHER',
      depositPercent: 0,
      paymentNote: '内部结算',
      incoterm: 'EXW',
      deliveryPlace: '仓库',
      internalSupply: { group: 'garment', receiverId: 'sales-b', markupPercent: 12.5 },
    };
    const commands = [
      { type: 'order.create', payload: { type: 'fabric', governance: baseInput } },
      { type: 'order.governance.saveDraft', payload: { orderId: 'o-1', input: baseInput } },
      {
        type: 'agent.proposal.create',
        payload: { command: { type: 'order.create', payload: { type: 'fabric', governance: { ...baseInput, internalSupply: { ...baseInput.internalSupply, markupPercent: 0 } } } } },
      },
      {
        type: 'agent.proposal.create',
        payload: { command: { type: 'order.governance.saveDraft', payload: { orderId: 'o-1', input: { ...baseInput, internalSupply: { ...baseInput.internalSupply, markupPercent: null } } } } },
      },
    ];
    for (const cmd of commands) {
      await expect(
        (repo as any).authorizeCompoundCommand(db, { ...salesA, companyId }, cmd),
      ).rejects.toMatchObject({ status: 403, code: 'FORBIDDEN' });
    }
    // With sensitive:profit, upfront authorization succeeds
    auth.users.get('sales-a')!.permissions.push('sensitive:profit');
    for (const cmd of commands) {
      await expect(
        (repo as any).authorizeCompoundCommand(db, { ...salesA, companyId }, cmd),
      ).resolves.toBeUndefined();
    }
  });
});
