import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import * as contract from './mistWorkspace';
import {
  applyMistCommand,
  createMistState,
  getMistReviewTasks,
  type MistCommand,
  type MistContext,
  type MistState,
} from './mistWorkspace';
import { resolveEffectiveReviewers, REVIEW_ESCALATION_MS } from './mistReview';
import { MistRepository } from '../mist/repository';
import { MistPrivateFiles } from '../mist/files';
import { mistApprovalAuthority } from '../mist/context';
import { MemoryMistDatabase, testActor, testAuthority } from '../mist/__tests__/support';
import { TEST_SIGNATURE } from '../mist/__tests__/signature';
import { CompanyAccessError } from '../auth/companyAccess';

type MockUser = {
  id: string;
  active: boolean;
  deletedAt?: Date | null;
  permissions: string[];
  departmentIds?: string[];
  globalBusinessScope?: boolean;
  businessAttributes?: string[];
  companyDenied?: boolean;
};

const routingEnv = vi.hoisted(() => ({
  users: new Map<string, MockUser>(),
  deptChains: new Map<string, string[]>(),
  claimLeader: '' as string,
  explicitOrderReviewers: new Map<string, string[]>(),
  orderMainByRequester: new Map<string, { reviewerIds: string[]; departmentSnapshotId: string }>(),
  orderMainByDept: new Map<string, { reviewerIds: string[]; departmentSnapshotId: string }>(),
  requesterDeptSnapshot: new Map<string, string>(),
}));

vi.mock('../auth/tokenHelpers', () => ({
  loadUserWithRoles: async (_db: unknown, id: string) => {
    const u = routingEnv.users.get(id);
    if (!u) return null;
    return { id: u.id, status: u.active ? 'active' : 'disabled', deletedAt: u.deletedAt ?? null };
  },
  buildLoadedAuthTokenPayload: async (_db: unknown, user: { id: string }, companyId?: string | null) => {
    const u = routingEnv.users.get(user.id);
    if (!u || u.companyDenied) throw new CompanyAccessError('COMPANY_ACCESS_DENIED', '成员已离开');
    return {
      userId: u.id,
      displayName: u.id,
      companyId: companyId ?? undefined,
      permissions: [...u.permissions],
      roles: [],
      departmentIds: [...(u.departmentIds || [])],
      globalBusinessScope: u.globalBusinessScope === true,
      businessAttributes: [...(u.businessAttributes || [])],
      authorizationLoaded: true,
    };
  },
}));

vi.mock('../orders/orderMainApprovalService', () => ({
  createOrderMainApprovalService: () => ({
    resolveEligibleReviewerIds: async (_db: unknown, domain: string) => {
      const list = routingEnv.explicitOrderReviewers.get(domain);
      if (!list) throw Object.assign(new Error('missing'), { code: 'ORDER_APPROVAL_AUTHORITY_MISSING' });
      return [...list];
    },
  }),
}));

vi.mock('../approvals/approvalRoutingService', () => ({
  createApprovalRoutingService: (opts: { eligibleReviewerIds?: readonly string[] }) => {
    const allowed = opts?.eligibleReviewerIds ? new Set(opts.eligibleReviewerIds) : null;
    const filter = (ids: readonly string[]) => (allowed ? ids.filter(id => allowed.has(id)) : [...ids]);
    return {
      resolveRequesterDepartmentSnapshot: async (requesterId: string) => ({
        departmentSnapshotId: routingEnv.requesterDeptSnapshot.get(requesterId) || 'dept-1',
      }),
      resolveReviewerByDepartment: async (requesterId: string) => {
        const list = filter(routingEnv.deptChains.get(requesterId) || []);
        if (!list.length) throw Object.assign(new Error('none'), { code: 'NO_REVIEWER_RESOLVED' });
        return { reviewerId: list[0], departmentSnapshotId: routingEnv.requesterDeptSnapshot.get(requesterId) || 'dept-1' };
      },
      resolveReviewerChainByDepartment: async (requesterId: string) => {
        const list = filter(routingEnv.deptChains.get(requesterId) || []);
        if (!list.length) throw Object.assign(new Error('none'), { code: 'NO_REVIEWER_RESOLVED' });
        return { reviewerId: list[0], reviewerIds: list, departmentSnapshotId: routingEnv.requesterDeptSnapshot.get(requesterId) || 'dept-1' };
      },
      resolveClaimLeader: async (requesterId: string) => {
        const id = routingEnv.claimLeader;
        if (!id || id === requesterId || (allowed && !allowed.has(id))) {
          throw Object.assign(new Error('none'), { code: 'NO_REVIEWER_RESOLVED' });
        }
        return { reviewerId: id, departmentSnapshotId: 'dept-1' };
      },
      resolveOrderMainReviewers: async (requesterId: string) => {
        const entry = routingEnv.orderMainByRequester.get(requesterId);
        const list = entry ? filter(entry.reviewerIds) : [];
        if (!list.length) throw Object.assign(new Error('none'), { code: 'NO_REVIEWER_RESOLVED' });
        return { reviewerIds: list, departmentSnapshotId: entry!.departmentSnapshotId };
      },
      resolveSubmittedOrderMainReviewers: async (deptId: string) => {
        const entry = routingEnv.orderMainByDept.get(deptId);
        const list = entry ? filter(entry.reviewerIds) : [];
        if (!list.length) throw Object.assign(new Error('none'), { code: 'NO_REVIEWER_RESOLVED' });
        return { reviewerIds: list, departmentSnapshotId: entry!.departmentSnapshotId };
      },
    };
  },
}));

const INTERNAL_SCOPE_RE = /\b(?:orders|quotations|procurement|aftersales|risk|vouchers|finance|inventory|production|qc):[a-z_:]+\b/;

function resetRoutingEnv() {
  routingEnv.users.clear();
  routingEnv.deptChains.clear();
  routingEnv.claimLeader = '';
  routingEnv.explicitOrderReviewers.clear();
  routingEnv.orderMainByRequester.clear();
  routingEnv.orderMainByDept.clear();
  routingEnv.requesterDeptSnapshot.clear();
}

describe('W38-2.1 首次采购/委外加工合同承诺审批禁止自审', () => {
  beforeEach(() => {
    resetRoutingEnv();
    vi.stubEnv('MIST_LOCAL_WORKSPACE', '0');
    vi.stubEnv('NODE_ENV', 'test');
  });
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('context.ts 移除本人放行后，兼任承诺审批人的主管提交采购合同时自动排除本人并沿汇报链路由至更高层领导', async () => {
    routingEnv.users.set('supervisor', {
      id: 'supervisor',
      active: true,
      permissions: ['procurement:write', 'procurement:approve'],
      departmentIds: ['dept-garment'],
      businessAttributes: ['garment_business'],
    });
    routingEnv.users.set('gm', {
      id: 'gm',
      active: true,
      permissions: ['procurement:approve'],
      departmentIds: ['dept-hq'],
      globalBusinessScope: true,
    });
    routingEnv.deptChains.set('supervisor', ['gm']);

    const db = {
      systemConfig: {
        findUnique: async () => ({ version: 2, value: { schemaVersion: 1, userIds: ['supervisor'] } }),
      },
    };
    const supervisorActor = {
      ...testActor('supervisor'),
      roles: [],
      companyId: 'company-a',
      departmentIds: ['dept-garment'],
      permissions: ['procurement:write', 'procurement:approve'],
    };

    const authority = await mistApprovalAuthority(db, supervisorActor, 'fulfillment.procurement.submit', ['supervisor', 'gm']);
    expect(authority.supplier['supplierCommitment.approvers.purchase.garment']?.userIds).toEqual(['gm']);
    expect(authority.supplier['supplierCommitment.approvers.processing.garment']?.userIds).toEqual(['gm']);

    // 显式名单同时含本人与其他同部门审批人时：排除本人、保留同事并并入更高层领导
    routingEnv.users.set('peer', {
      id: 'peer',
      active: true,
      permissions: ['procurement:approve'],
      departmentIds: ['dept-garment'],
      businessAttributes: ['garment_business'],
    });
    const db2 = {
      systemConfig: {
        findUnique: async () => ({ version: 3, value: { schemaVersion: 1, userIds: ['supervisor', 'peer'] } }),
      },
    };
    const authority2 = await mistApprovalAuthority(db2, supervisorActor, 'fulfillment.procurement.submit', ['supervisor', 'peer', 'gm']);
    expect(authority2.supplier['supplierCommitment.approvers.purchase.garment']?.userIds).toEqual(['peer', 'gm']);
  });

  it('fulfillment.procurement.submit 剔除申请人本人（仅剩本人时抛 PRECONDITION），decide 显式拒绝自审（含单单与合并采购）', () => {
    let seq = 0;
    const baseCtx: MistContext = {
      id: () => `w38-po-${++seq}`,
      now: '2026-11-10T08:00:00Z',
      actorId: 'supervisor',
      actorName: '张主管',
      authority: {
        supplier: {
          'supplierCommitment.approvers.purchase.garment': { version: 1, userIds: ['supervisor'] },
          'supplierCommitment.approvers.processing.garment': { version: 1, userIds: ['supervisor', 'gm'] },
        },
        orderReviewerIds: { garment: ['gm'], fabric: ['gm'] },
      },
    };
    let state = createMistState(baseCtx, 'empty');
    state.customers.push({
      id: 'c-1', name: 'Nordic Co', code: 'NC', country: 'SE', city: 'Stockholm', industry: 'Apparel',
      owner: '张主管', ownerId: 'supervisor', grade: 'A', currency: 'USD', terms: 'TT', incoterm: 'FOB',
      categories: '成衣', creditLimit: 0, since: '2026-01-01',
    });
    state.files.push({
      id: 'po-pdf', name: 'customer-po.pdf', mimeType: 'application/pdf', size: 120,
      storageKey: 'ws/po-pdf', createdAt: baseCtx.now,
    });
    state.market.suppliers.push({
      id: 'sup-1', code: 'S-1', name: '华东制衣厂', kind: 'factory', category: '成衣',
      contact: '李厂长', phone: '', email: '', address: '杭州', currency: 'USD',
      terms: '月结30天', status: 'active', statusFrom: '2026-01-01', blockReason: '',
      certificates: [], bankAccounts: [], note: '', fileIds: [], createdAt: baseCtx.now, updatedAt: baseCtx.now,
    } as any);
    const run = (cmd: MistCommand, override?: Partial<MistContext>) => {
      const res = applyMistCommand(state, cmd, { ...baseCtx, ...override });
      state = res.state;
      return res.result;
    };
    const orderId = run({
      type: 'order.create',
      payload: {
        type: 'garment', customerId: 'c-1', season: 'AW26', currency: 'USD', due: '2026-12-20', ownerId: 'supervisor',
        governance: {
          kind: 'external', poNumber: 'PO-W38-1', confirmationFileIds: ['po-pdf'],
          internalPurpose: '', receiver: '', paymentMethod: 'OA', depositPercent: null,
          paymentNote: 'OA 30天', incoterm: 'FOB', deliveryPlace: '上海',
        },
        lines: [
          { name: '大衣 A', style: 'ST-A', img: 'coat', qty: 100, unit: '件', price: 50, fulfillmentMode: 'trims_cmt', cmtIncludedItems: [] },
          { name: '大衣 B', style: 'ST-B', img: 'coat', qty: 80, unit: '件', price: 60, fulfillmentMode: 'trims_cmt', cmtIncludedItems: [] },
        ],
      },
    }).orderId as string;
    run({ type: 'order.governance.submit', payload: { orderId } });
    run({ type: 'order.governance.decide', payload: { id: orderId, decision: 'approved', note: '批准主单' } }, { actorId: 'gm', actorName: '顾总' });

    const [lineA, lineB] = state.orderLines.filter(l => l.orderId === orderId);
    // 1. 仅配置申请人本人：submit 剔除本人后为空，抛出清晰 PRECONDITION
    const poMatId = run({
      type: 'fulfillment.procurement.save',
      payload: {
        orderId, lineId: lineA.id, kind: 'material', materialKind: 'trims', supplierId: 'sup-1',
        description: '拉链辅料', quantity: 100, unit: '件', price: 2, currency: 'USD',
        due: '2026-12-01', terms: '月结', destination: '上海仓', note: '', fileIds: [],
      },
    }).id as string;
    expect(() => run({ type: 'fulfillment.procurement.submit', payload: { id: poMatId } })).toThrow(/申请人以外/);

    // 2. 配置含本人与上级（['supervisor', 'gm']）：submit 冻结 reviewerIds 自动剔除本人，仅留 ['gm']
    const poProcId = run({
      type: 'fulfillment.procurement.save',
      payload: {
        orderId, lineId: lineA.id, kind: 'processing', supplierId: 'sup-1',
        description: '成衣委外加工', quantity: 100, unit: '件', price: 12, currency: 'USD',
        due: '2026-12-05', terms: '月结', destination: '上海仓', note: '', fileIds: [],
      },
    }).id as string;
    run({ type: 'fulfillment.procurement.submit', payload: { id: poProcId } });
    const submittedPo = state.fulfillment.purchases.find(p => p.id === poProcId)!;
    expect(submittedPo.reviewerIds).toEqual(['gm']);

    // 3. 即使历史脏数据把申请人本人塞进了 reviewerIds 且 authority 也含本人，decide 仍显式拒绝自审
    submittedPo.reviewerIds = ['supervisor', 'gm'];
    expect(() => run({
      type: 'fulfillment.procurement.decide',
      payload: { id: poProcId, decision: 'approved', note: '尝试自批' },
    })).toThrow(/名单/);
    expect(submittedPo.state).toBe('pending');

    // 上级领导可正常审批通过
    run({
      type: 'fulfillment.procurement.decide',
      payload: { id: poProcId, decision: 'approved', note: '核对单价交期通过' },
    }, { actorId: 'gm', actorName: '顾总' });
    expect(state.fulfillment.purchases.find(p => p.id === poProcId)!.state).toBe('approved');

    // 4. 合并采购单同样剔除本人并禁止自审
    const batch = run({
      type: 'fulfillment.procurement.saveBatch',
      payload: {
        kind: 'material', materialKind: 'trims', supplierId: 'sup-1', currency: 'USD',
        due: '2026-12-02', terms: '月结', destination: '上海仓', note: '', fileIds: [],
        items: [
          { orderId, lineId: lineA.id, description: '纽扣 A', quantity: 100, unit: '件', price: 1 },
          { orderId, lineId: lineB.id, description: '纽扣 B', quantity: 80, unit: '件', price: 1 },
        ],
      },
    });
    expect(() => run({ type: 'fulfillment.procurement.submit', payload: { id: batch.id as string } })).toThrow(/申请人以外/);
    run({ type: 'fulfillment.procurement.submit', payload: { id: batch.id as string } }, {
      authority: {
        ...baseCtx.authority!,
        supplier: { 'supplierCommitment.approvers.purchase.garment': { version: 2, userIds: ['supervisor', 'gm'] } },
      },
    });
    const batchMembers = state.fulfillment.purchases.filter(p => p.groupId === batch.groupId);
    expect(batchMembers).toHaveLength(2);
    for (const m of batchMembers) expect(m.reviewerIds).toEqual(['gm']);
    expect(() => run({
      type: 'fulfillment.procurement.decide',
      payload: { id: batch.id as string, decision: 'approved', note: '合并单尝试自审' },
    }, {
      authority: {
        ...baseCtx.authority!,
        supplier: { 'supplierCommitment.approvers.purchase.garment': { version: 2, userIds: ['supervisor', 'gm'] } },
      },
    })).toThrow(/名单/);
  });
});

describe('W38-2.4 四类审批决定后的申请人结果通知（批准与退回）', () => {
  function buildDomainFixture() {
    let seq = 0;
    const baseCtx: MistContext = {
      id: () => `w38-n-${++seq}`,
      now: '2026-11-10T08:00:00Z',
      actorId: 'sales',
      actorName: '林澈',
      members: [
        { id: 'sales', name: '林澈', active: true, groups: ['fabric', 'garment'] },
        { id: 'manager', name: '张主管', active: true, groups: ['fabric', 'garment'] },
        { id: 'warehouse', name: '陈仓管', active: true, groups: ['fabric', 'garment'] },
      ],
      authority: {
        supplier: {
          'supplierCommitment.approvers.processing.garment': { version: 1, userIds: ['manager'] },
          'supplierCommitment.approvers.purchase.garment': { version: 1, userIds: ['manager'] },
        },
        orderReviewerIds: { garment: ['manager'], fabric: ['manager'] },
        businessReviewerId: 'manager',
        businessReviewerIds: ['manager'],
      },
    };
    let state = createMistState(baseCtx, 'empty');
    state.customers.push({
      id: 'cust-1', name: 'Alpine Studio', code: 'AS', country: 'CH', city: 'Zurich', industry: 'Apparel',
      owner: '林澈', ownerId: 'sales', grade: 'A', currency: 'USD', terms: 'OA 30', incoterm: 'FOB',
      categories: '成衣', creditLimit: 0, since: '2026-01-01',
    });
    state.files.push(
      { id: 'f-po', name: 'po.pdf', mimeType: 'application/pdf', size: 100, storageKey: 'ws/f-po', createdAt: baseCtx.now },
      { id: 'f-concession', name: 'customer-accept.pdf', mimeType: 'application/pdf', size: 100, storageKey: 'ws/f-con', createdAt: baseCtx.now },
    );
    state.market.products.push({
      id: 'prod-1', sku: 'COAT-1', name: '双面呢大衣', category: 'garment', status: 'active',
      sourceDevId: '', sourceVersionId: '', unit: '件', cost: '80', refPrice: '120', currency: 'USD',
      supplierId: '', supplier: '', spec: '100% Wool', note: '', fileIds: [], createdAt: baseCtx.now, updatedAt: baseCtx.now,
    } as any);
    state.market.suppliers.push({
      id: 'sup-1', code: 'SUP-1', name: '华东制衣厂', kind: 'factory', category: '成衣',
      contact: '王厂长', phone: '', email: '', address: '苏州', currency: 'USD',
      terms: '月结', status: 'active', statusFrom: '2026-01-01', blockReason: '',
      certificates: [], bankAccounts: [], note: '', fileIds: [], createdAt: baseCtx.now, updatedAt: baseCtx.now,
    } as any);
    state.fulfillment.warehouses.push({ id: 'wh-1', name: '上海主仓', location: '上海', active: true } as any);
    const run = (cmd: MistCommand, override?: Partial<MistContext>) => {
      const res = applyMistCommand(state, cmd, { ...baseCtx, ...override });
      state = res.state;
      return res.result;
    };
    const orderId = run({
      type: 'order.create',
      payload: {
        type: 'garment', customerId: 'cust-1', season: 'AW26', currency: 'USD', due: '2026-12-25', ownerId: 'sales',
        governance: {
          kind: 'external', poNumber: 'PO-N-1', confirmationFileIds: ['f-po'],
          internalPurpose: '', receiver: '', paymentMethod: 'OA', depositPercent: null,
          paymentNote: 'OA 30天', incoterm: 'FOB', deliveryPlace: '上海',
        },
        lines: [{ name: '双面呢大衣', style: 'COAT-1', img: 'coat', qty: 50, unit: '件', price: 120, fulfillmentMode: 'cmt', cmtIncludedItems: [] }],
      },
    }).orderId as string;
    run({ type: 'order.governance.submit', payload: { orderId } });
    run({ type: 'order.governance.decide', payload: { id: orderId, decision: 'approved', note: '批准' } }, { actorId: 'manager', actorName: '张主管' });
    const lineId = state.orderLines.find(l => l.orderId === orderId)!.id;
    const poId = run({
      type: 'fulfillment.procurement.save',
      payload: {
        orderId, lineId, kind: 'processing', supplierId: 'sup-1', description: '双面呢大衣加工',
        quantity: 50, unit: '件', price: 30, currency: 'USD', due: '2026-12-10', terms: '月结', destination: '上海主仓', note: '', fileIds: [],
      },
    }).id as string;
    run({ type: 'fulfillment.procurement.submit', payload: { id: poId } });
    run({ type: 'fulfillment.procurement.decide', payload: { id: poId, decision: 'approved', note: '批准加工' } }, { actorId: 'manager', actorName: '张主管' });
    const branchId = state.productions.find(p => p.sourcePurchaseId === poId)!.id;
    return { get state() { return state; }, run, orderId, lineId, poId, branchId, baseCtx };
  }

  it.each(['approved', 'rejected'] as const)('报价偏差审批 %s 后向申请人发送 quotations 深链通知且不泄露内部权限码', decision => {
    const f = buildDomainFixture();
    const quoteId = f.run({
      type: 'market.quotation.save',
      payload: {
        input: {
          customerId: 'cust-1', currency: 'USD', season: 'AW26', validUntil: '2026-12-30',
          deliveryTerms: 'FOB', paymentTerms: 'OA 30',
          lines: [{ productId: 'prod-1', sourceDevId: '', sourceVersionId: '', name: '双面呢大衣', style: 'COAT-1', specification: '', qty: '50', unit: '件', price: '70', cost: '80', amount: '3500' }],
        },
      },
    }).id as string;
    f.run({ type: 'market.quotation.submit', payload: { id: quoteId } });
    const before = f.state.notifications.length;
    f.run({ type: 'market.quotation.decide', payload: { id: quoteId, decision, note: decision === 'approved' ? '战略客户特批' : '毛利过低请重算' } }, { actorId: 'manager', actorName: '张主管' });
    expect(f.state.notifications.length).toBe(before + 1);
    const n = f.state.notifications[0];
    expect(n.recipientIds).toEqual(['sales']);
    expect(n.target).toEqual({ view: 'quotations', id: quoteId });
    expect(n.title).toContain(decision === 'approved' ? '报价审批已批准' : '报价审批已退回');
    expect(n.detail).toContain('张主管');
    expect(n.title + ' ' + n.detail).not.toMatch(INTERNAL_SCOPE_RE);
  });

  it.each(['approved', 'rejected'] as const)('WIP 在制承接审批 %s 后向申请人发送 production-board 深链通知且不泄露内部权限码', decision => {
    const f = buildDomainFixture();
    f.run({
      type: 'fulfillment.production.intake',
      payload: {
        productionId: f.branchId, asOf: '2026-11-10', sourceName: '工厂日报',
        evidence: '已完成裁剪 20 件', fileIds: [], stage: 'cut', percent: 30, quantity: 20,
      },
    });
    const roundId = f.state.fulfillment.productionFacts.find(x => x.productionId === f.branchId)!.intakes![0].id;
    const before = f.state.notifications.length;
    f.run({ type: 'fulfillment.production.intake.decide', payload: { id: roundId, decision, note: decision === 'approved' ? '核实无误' : '请补工厂凭证' } }, { actorId: 'manager', actorName: '张主管' });
    expect(f.state.notifications.length).toBe(before + 1);
    const n = f.state.notifications[0];
    expect(n.recipientIds).toEqual(['sales']);
    expect(n.target).toEqual({ view: 'production-board', id: f.branchId });
    expect(n.title).toContain(decision === 'approved' ? '在制承接审批已批准' : '在制承接审批已退回');
    expect(n.detail).toContain('张主管');
    expect(n.title + ' ' + n.detail).not.toMatch(INTERNAL_SCOPE_RE);
  });

  it.each(['approved', 'rejected'] as const)('QC 让步接收审批 %s 后向申请人发送 qc-workbench 深链通知且不泄露内部权限码', decision => {
    const f = buildDomainFixture();
    f.run({
      type: 'fulfillment.production.intake',
      payload: { productionId: f.branchId, asOf: '2026-11-10', sourceName: '工厂', evidence: '已在产', fileIds: [], stage: 'cut', percent: 30, quantity: 15 },
    });
    f.run({ type: 'fulfillment.production.plan', payload: { productionId: f.branchId, sizes: [{ size: 'M', quantity: 50 }] } });
    const qcTaskId = f.run({
      type: 'fulfillment.qc.request',
      payload: {
        source: { kind: 'orderLine', orderId: f.orderId, lineId: f.lineId, productionId: f.branchId },
        domain: 'garment', kind: 'production', factory: '华东制衣厂', location: '苏州', contact: '王厂长', due: '2026-11-15',
      },
    }).id as string;
    f.run({ type: 'fulfillment.qc.claim', payload: { id: qcTaskId, domain: 'garment' } }, { actorId: 'qc-1', actorName: '质检员' });
    f.run({
      type: 'fulfillment.qc.report',
      payload: {
        id: qcTaskId, domain: 'garment', location: '苏州', result: 'reject', report: '色差轻微偏差',
        opinion: '需客户确认', reviewedAt: '2026-11-10T07:00:00Z', measurements: [], fileIds: [],
        sizeChecks: [{ size: 'M', inspected: 5, result: 'reject', evidence: '袖口略偏' }],
      },
    }, { actorId: 'qc-1', actorName: '质检员' });
    const dispId = f.run({
      type: 'fulfillment.qc.dispose',
      payload: {
        id: qcTaskId, kind: 'concession', note: '客户书面同意收货', fileIds: ['f-concession'],
        scope: '全批 50 件轻微色差让步', customerEvidence: '2026-11-10 邮件确认',
      },
    }).dispositionId as string;
    const before = f.state.notifications.length;
    f.run({ type: 'fulfillment.qc.concession.decide', payload: { id: dispId, decision, note: decision === 'approved' ? '同意按客户书面确认放行' : '客户依据不足' } }, { actorId: 'manager', actorName: '张主管' });
    expect(f.state.notifications.length).toBe(before + 1);
    const n = f.state.notifications[0];
    expect(n.recipientIds).toEqual(['sales']);
    expect(n.target).toEqual({ view: 'qc-workbench', id: qcTaskId });
    expect(n.title).toContain(decision === 'approved' ? '让步接收审批已批准' : '让步接收审批已退回');
    expect(n.detail).toContain('张主管');
    expect(n.title + ' ' + n.detail).not.toMatch(INTERNAL_SCOPE_RE);
  });

  it.each(['approved', 'rejected'] as const)('库存盘点调整审批 %s 后向申请人发送 inventory 深链通知且不泄露内部权限码', decision => {
    const f = buildDomainFixture();
    const stockId = f.run({
      type: 'fulfillment.stock.receiveOther',
      payload: {
        orderId: f.orderId, lineId: f.lineId, reason: 'leftover', source: '余料入库',
        name: '双面呢大衣', unit: '件', quantity: 20, warehouseId: 'wh-1', location: 'A-01', evidence: '点收入库',
      },
    }, { actorId: 'warehouse', actorName: '陈仓管' }).id as string;
    const countId = f.run({
      type: 'fulfillment.stock.count',
      payload: { warehouseId: 'wh-1', lines: [{ stockId, location: 'A-01', counted: 18 }], note: '月度实盘差异 2 件' },
    }, { actorId: 'warehouse', actorName: '陈仓管' }).id as string;
    const before = f.state.notifications.length;
    f.run({ type: 'fulfillment.stock.count.decide', payload: { id: countId, decision, note: decision === 'approved' ? '批准调账' : '请复盘核对' } }, { actorId: 'manager', actorName: '张主管' });
    expect(f.state.notifications.length).toBe(before + 1);
    const n = f.state.notifications[0];
    expect(n.recipientIds).toEqual(['warehouse']);
    expect(n.target).toEqual({ view: 'inventory', id: stockId });
    expect(n.title).toContain(decision === 'approved' ? '盘点调整审批已批准' : '盘点调整审批已退回');
    expect(n.detail).toContain('张主管');
    expect(n.title + ' ' + n.detail).not.toMatch(INTERNAL_SCOPE_RE);
  });
});

describe('W38-2.2 & W38-2.3 仓储端到端：全员失活防死锁、安全底线、首顺位即时补位与提级写侧强鉴权', () => {
  const companyId = 'company-w38';
  const now = '2026-11-10T08:00:00.000Z';
  let dir: string;
  let db: MemoryMistDatabase;
  let auth: ReturnType<typeof testAuthority>;
  let repo: MistRepository;
  let wid: string;
  let reqSeq = 0;

  const companyActor = (id: string) => ({
    ...testActor(id),
    companyId,
    roles: [],
    departmentIds: [...(routingEnv.users.get(id)?.departmentIds || [])],
    globalBusinessScope: routingEnv.users.get(id)?.globalBusinessScope === true,
    businessAttributes: [...(routingEnv.users.get(id)?.businessAttributes || [])],
    authorizationLoaded: true as const,
  });

  function registerUser(id: string, cfg: Omit<MockUser, 'id'>) {
    routingEnv.users.set(id, { id, ...cfg });
    auth.users.set(id, { active: cfg.active, permissions: [...cfg.permissions] });
    const existing = db.companyMembers.find(m => m.companyId === companyId && m.userId === id);
    if (existing) existing.status = cfg.active ? 'active' : 'suspended';
    else db.companyMembers.push({ companyId, userId: id, status: cfg.active ? 'active' : 'suspended' });
    db.accounts.set(id, { displayName: id, status: cfg.active ? 'active' : 'disabled', deletedAt: cfg.deletedAt ?? null });
  }

  function disableUser(id: string) {
    const u = routingEnv.users.get(id);
    if (u) u.active = false;
    const a = auth.users.get(id);
    if (a) a.active = false;
    const cm = db.companyMembers.find(m => m.companyId === companyId && m.userId === id);
    if (cm) cm.status = 'suspended';
    db.accounts.set(id, { displayName: id, status: 'disabled', deletedAt: null });
  }

  function setUserPermissions(id: string, permissions: string[]) {
    const u = routingEnv.users.get(id);
    if (u) u.permissions = [...permissions];
    const a = auth.users.get(id);
    if (a) a.permissions = [...permissions];
  }

  async function exec(who: string, command: MistCommand, extra?: { signature?: { svg: string } }) {
    const rev = db.workspaces.get(wid)!.revision;
    return repo.execute(companyActor(who), wid, {
      requestId: `w38-cmd-${++reqSeq}`,
      expectedRevision: rev,
      command,
      ...extra,
    });
  }

  let claimProofFileId = '';
  let poFileId = '';
  let conFileId = '';

  async function seedBaseCompany() {
    const allBiz = [
      'orders:read', 'orders:write', 'relations:read', 'relations:write',
      'quotations:read', 'quotations:write', 'products:read', 'products:write',
      'procurement:read', 'procurement:write', 'production:read', 'production:write',
      'qc:read', 'qc:write', 'inventory:read', 'inventory:write',
      'invoices:read', 'invoices:write', 'vouchers:read', 'vouchers:write',
      'aftersales:read', 'aftersales:write', 'risk:read', 'risk:write',
      'finance:read', 'finance:payment_request:create', 'suppliers:read', 'suppliers:write',
      'shipments:read', 'shipments:write', 'customs:read', 'customs:write',
    ];
    const allApprove = [
      ...allBiz,
      'quotations:approve', 'procurement:approve', 'aftersales:approve',
      'finance:payment_request:approve', 'vouchers:approve:pay_lt5',
      'vouchers:approve:pay_gt5', 'vouchers:approve:pay_new_supplier',
    ];
    registerUser('sales', { active: true, permissions: allBiz, departmentIds: ['dept-1'], businessAttributes: ['garment_business', 'fabric_business'] });
    registerUser('mgr1', { active: true, permissions: allApprove, departmentIds: ['dept-1'], businessAttributes: ['garment_business', 'fabric_business'] });
    registerUser('mgr2', { active: true, permissions: allApprove, departmentIds: ['dept-1'], businessAttributes: ['garment_business', 'fabric_business'] });
    registerUser('gm', { active: true, permissions: allApprove, departmentIds: ['dept-hq'], globalBusinessScope: true });
    registerUser('newgm', { active: true, permissions: allApprove, departmentIds: ['dept-hq'], globalBusinessScope: true });
    registerUser('qc1', { active: true, permissions: ['qc:read', 'qc:write', 'qc:garment_chain:write', 'orders:read', 'production:read'], departmentIds: ['dept-qc'], globalBusinessScope: true });

    db.departments.push({ id: 'dept-1', companyId, parentId: null, headId: 'mgr1', status: 'active' });
    db.userDepartments.set('sales', 'dept-1');
    db.userDepartments.set('mgr1', 'dept-1');
    db.userDepartments.set('mgr2', 'dept-1');

    routingEnv.requesterDeptSnapshot.set('sales', 'dept-1');
    routingEnv.deptChains.set('sales', ['mgr1', 'gm']);
    routingEnv.orderMainByRequester.set('sales', { reviewerIds: ['mgr1', 'gm'], departmentSnapshotId: 'dept-1' });
    routingEnv.orderMainByDept.set('dept-1', { reviewerIds: ['mgr1', 'gm'], departmentSnapshotId: 'dept-1' });
    routingEnv.claimLeader = 'gm';

    const created = await repo.create(testActor('sales'), { name: 'W38 Company', seed: 'empty' });
    wid = created.id;
    const row = db.workspaces.get(wid)!;
    row.companyId = companyId;
    const upload = async (name: string, body: string) => {
      const rev = db.workspaces.get(wid)!.revision;
      const r = await repo.upload(companyActor('sales'), wid, { requestId: `w38-up-${++reqSeq}`, expectedRevision: rev }, {
        bytes: Buffer.from(body), name, mimeType: 'text/plain',
      });
      return (r.receipt.result.fileId || r.receipt.result.id) as string;
    };
    poFileId = await upload('po.txt', 'customer-po-evidence');
    claimProofFileId = await upload('claim-proof.txt', 'claim-evidence');
    conFileId = await upload('concession.txt', 'concession-evidence');
    const s: MistState = db.workspaces.get(wid)!.state;
    s.customers.push({
      id: 'cust-1', name: 'Nordic Co', code: 'NC', country: 'SE', city: 'Stockholm', industry: 'Apparel',
      owner: 'sales', ownerId: 'sales', grade: 'A', currency: 'USD', terms: 'OA', incoterm: 'FOB',
      categories: '成衣', creditLimit: 0, since: '2026-01-01',
    });
    s.market.products.push({
      id: 'prod-1', sku: 'SKU-1', name: '大衣', category: 'garment', status: 'active',
      sourceDevId: '', sourceVersionId: '', unit: '件', cost: '80', refPrice: '120', currency: 'USD',
      supplierId: '', supplier: '', spec: 'Wool', note: '', fileIds: [], createdAt: now, updatedAt: now,
    } as any);
    s.market.suppliers.push({
      id: 'sup-1', code: 'S-1', name: '华东制衣厂', kind: 'factory', category: '成衣',
      contact: '李厂长', phone: '', email: '', address: '杭州', currency: 'CNY',
      terms: '月结', status: 'active', statusFrom: '2026-01-01', blockReason: '',
      certificates: [], bankAccounts: [{ id: 'ba-1', state: 'active', currency: 'CNY', bankName: '招行', accountName: '华东制衣厂', accountNo: '62220001', addedAt: now }],
      note: '', fileIds: [], createdAt: now, updatedAt: now,
    } as any);
    s.fulfillment.warehouses.push({ id: 'wh-1', name: '上海仓', location: '上海', active: true } as any);
  }

  beforeEach(async () => {
    resetRoutingEnv();
    reqSeq = 0;
    vi.stubEnv('MIST_LOCAL_WORKSPACE', '0');
    vi.stubEnv('NODE_ENV', 'test');
    dir = await mkdtemp(path.join(tmpdir(), 'mist-w38-resilience-'));
    db = new MemoryMistDatabase();
    auth = testAuthority();
    repo = new MistRepository(db, contract, new MistPrivateFiles(dir), auth.authorize, () => new Date(now));
    await seedBaseCompany();
  });

  afterEach(async () => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
    await rm(dir, { recursive: true, force: true });
  });

  it('resolveEffectiveReviewers 纯函数安全底线：只要冻结名单仍有 1 人有效则严禁兜底，全员失活时自动接替且严禁排除账号', () => {
    // 仍有 1 人有效：绝不放行新主管 newMgr，且原二顺位 gm 自动升至 [0]
    expect(resolveEffectiveReviewers(['mgr1', 'gm'], ['newMgr', 'gm'], { excludedIds: ['sales'] }))
      .toEqual({ reviewerIds: ['gm'], fallbackActive: false });
    // 全员失活：启用实时接替审批人，严格排除申请人与已签人
    expect(resolveEffectiveReviewers(['mgr1'], ['sales', 'signed1', 'newMgr', 'gm'], { excludedIds: ['sales', 'signed1'] }))
      .toEqual({ reviewerIds: ['newMgr', 'gm'], fallbackActive: true });
    // 主单场景：正常保留 D10 显式授权申请人，但全员失活兜底时通过 fallbackExcludedIds 严禁申请人自审
    expect(resolveEffectiveReviewers(['sales'], ['sales'], { fallbackExcludedIds: ['sales'] }))
      .toEqual({ reviewerIds: ['sales'], fallbackActive: false });
    expect(resolveEffectiveReviewers(['oldHead'], ['sales', 'newHead'], { fallbackExcludedIds: ['sales'] }))
      .toEqual({ reviewerIds: ['newHead'], fallbackActive: true });
  });

  it('首顺位失活即时提升下一顺位（0 需苦等 24h）+ 严防新主管越权截批安全底线 + 三级链补位提级', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(Date.parse(now));

    // 三级链：['mgr1', 'mgr2', 'gm']
    routingEnv.deptChains.set('sales', ['mgr1', 'mgr2', 'gm']);
    const qId = (await exec('sales', {
      type: 'market.quotation.save',
      payload: {
        input: {
          customerId: 'cust-1', currency: 'USD', season: 'AW26', validUntil: '2026-12-30',
          deliveryTerms: 'FOB', paymentTerms: 'OA',
          lines: [{ productId: 'prod-1', sourceDevId: '', sourceVersionId: '', name: '大衣', style: 'SKU-1', specification: '', qty: '10', unit: '件', price: '70', cost: '80', amount: '700' }],
        },
      },
    })).receipt.result.id as string;
    const submitRes = await exec('sales', { type: 'market.quotation.submit', payload: { id: qId } });
    const reviewId = submitRes.receipt.result.reviewId as string;

    // 1. 提交 1 分钟后（远未满 24h）：mgr1 为 primary，mgr2 / gm 处于 higher_standby
    vi.setSystemTime(Date.parse(now) + 60_000);
    expect((await repo.listReviews(companyActor('mgr1'))).find(r => r.id === reviewId)).toMatchObject({ canDecide: true, queueRole: 'primary', canEscalate: true });
    expect((await repo.listReviews(companyActor('mgr2'))).find(r => r.id === reviewId)).toMatchObject({ canDecide: true, queueRole: 'higher_standby', canEscalate: false });
    expect((await repo.listReviews(companyActor('gm'))).find(r => r.id === reviewId)).toMatchObject({ canDecide: true, queueRole: 'higher_standby', canEscalate: false });

    // 2. 原首顺位 mgr1 离职停用，且部门任命了未在冻结名单的新主管 newgm；但冻结名单中 mgr2 与 gm 仍在职有效
    disableUser('mgr1');
    routingEnv.deptChains.set('sales', ['newgm', 'mgr2', 'gm']);
    // 安全底线：仍有在职有效冻结审批人，newgm 绝不能看到或截批！
    expect((await repo.listReviews(companyActor('newgm'))).find(r => r.id === reviewId)).toBeUndefined();
    await expect(repo.decideReview(companyActor('newgm'), wid, reviewId, {
      requestId: 'hijack-attempt', expectedRevision: db.workspaces.get(wid)!.revision, decision: 'approved', note: '越权截批',
    })).rejects.toMatchObject({ status: 404 });
    await expect(exec('newgm', { type: 'market.quotation.decide', payload: { id: qId, decision: 'approved', note: '命令越权截批' } }))
      .rejects.toMatchObject({ code: 'FORBIDDEN' });

    // 首顺位失活即时提升：仅过 1 分钟，mgr2 立刻升为 primary（0 需苦等 24h）且可提级给 gm！
    expect((await repo.listReviews(companyActor('mgr2'))).find(r => r.id === reviewId)).toMatchObject({
      canDecide: true, queueRole: 'primary', canEscalate: true,
    });
    expect((await repo.listReviews(companyActor('gm'))).find(r => r.id === reviewId)).toMatchObject({
      canDecide: true, queueRole: 'higher_standby', canEscalate: false,
    });

    // mgr2 补位提级给 gm → gm 立刻进入 escalated；随后无关写入不误清该提级
    await repo.escalateReview(companyActor('mgr2'), wid, reviewId, {
      requestId: 'promoted-esc', expectedRevision: db.workspaces.get(wid)!.revision, reason: '原主管离职，请总经理复核',
    });
    expect((await repo.listReviews(companyActor('gm'))).find(r => r.id === reviewId)).toMatchObject({
      canDecide: true, queueRole: 'escalated',
    });
    // 触发无关写入命令，验证 mistWorkspace 不会误清 promotedPrimary 提级
    await exec('sales', { type: 'calendar.save', payload: { title: '例会', date: '2026-11-15', time: '10:00', note: '' } });
    expect((await repo.listReviews(companyActor('gm'))).find(r => r.id === reviewId)).toMatchObject({
      canDecide: true, queueRole: 'escalated',
    });

    // 3. 若 mgr2 也离职停用，冻结名单只剩 gm → gm 立即升为 primary 且 canEscalate=false（即使未满 24h）
    disableUser('mgr2');
    vi.setSystemTime(Date.parse(now) + 120_000);
    expect((await repo.listReviews(companyActor('gm'))).find(r => r.id === reviewId)).toMatchObject({
      canDecide: true, queueRole: 'primary', canEscalate: false,
    });
    // gm 只剩一人时不能提级
    await expect(repo.escalateReview(companyActor('gm'), wid, reviewId, {
      requestId: 'gm-no-higher', expectedRevision: db.workspaces.get(wid)!.revision, reason: '无人可提级',
    })).rejects.toMatchObject({ status: 422 });
  });

  it('W38-2.3 review.escalate 写侧强验实时审批资格：已撤权/改派审批人经 escalateReview 与直调 commands 均被 403 拦截且 0 骚扰通知', async () => {
    routingEnv.deptChains.set('sales', ['mgr1', 'gm']);
    const qId = (await exec('sales', {
      type: 'market.quotation.save',
      payload: {
        input: {
          customerId: 'cust-1', currency: 'USD', season: 'AW26', validUntil: '2026-12-30',
          deliveryTerms: 'FOB', paymentTerms: 'OA',
          lines: [{ productId: 'prod-1', sourceDevId: '', sourceVersionId: '', name: '大衣', style: 'SKU-1', specification: '', qty: '10', unit: '件', price: '70', cost: '80', amount: '700' }],
        },
      },
    })).receipt.result.id as string;
    const reviewId = (await exec('sales', { type: 'market.quotation.submit', payload: { id: qId } })).receipt.result.reviewId as string;

    // 1. 撤销 mgr1 的 quotations:approve 权限（保留读/写权），模拟已撤权审批人直调接口
    const mgr1Perms = routingEnv.users.get('mgr1')!.permissions.filter(p => p !== 'quotations:approve');
    setUserPermissions('mgr1', mgr1Perms);
    const notifBefore = db.workspaces.get(wid)!.state.notifications.length;

    // listReviews 确认 canDecide/canEscalate 为假（或不可见）
    expect((await repo.listReviews(companyActor('mgr1'))).find(r => r.id === reviewId)).toBeUndefined();
    // 经 escalateReview 被 403 拦截
    await expect(repo.escalateReview(companyActor('mgr1'), wid, reviewId, {
      requestId: 'revoked-esc-1', expectedRevision: db.workspaces.get(wid)!.revision, reason: '已撤权伪造提级',
    })).rejects.toMatchObject({ status: 403, code: 'FORBIDDEN' });
    // 绕过 escalateReview 直接调 commands review.escalate 同样被 403 拦截
    await expect(exec('mgr1', { type: 'review.escalate', payload: { reviewId, reason: '直调命令伪造提级' } }))
      .rejects.toMatchObject({ status: 403, code: 'FORBIDDEN' });
    expect(db.workspaces.get(wid)!.state.reviewEscalations?.[reviewId]).toBeUndefined();
    expect(db.workspaces.get(wid)!.state.notifications.length).toBe(notifBefore);

    // 2. 恢复 quotations:approve 但部门主管已改派为 mgr2（原首顺位 mgr1 不再在实时链上，gm 仍在冻结名单中）
    setUserPermissions('mgr1', [...mgr1Perms, 'quotations:approve']);
    routingEnv.deptChains.set('sales', ['mgr2', 'gm']);
    await expect(repo.escalateReview(companyActor('mgr1'), wid, reviewId, {
      requestId: 'rerouted-esc', expectedRevision: db.workspaces.get(wid)!.revision, reason: '已改派前主管提级',
    })).rejects.toMatchObject({ status: 403, code: 'FORBIDDEN' });
    expect(db.workspaces.get(wid)!.state.notifications.length).toBe(notifBefore);
  });

  it('索赔单人冻结防死锁：原总领导停用后，新总领导可见、可读冻结附件、合法批复并成功执行生成共案贷项；严拒申请人自审', async () => {
    // 准备已批准订单 + 已确认发票 + 客诉案件与折让处置
    const orderId = (await exec('sales', {
      type: 'order.create',
      payload: {
        type: 'garment', customerId: 'cust-1', season: 'AW26', currency: 'USD', due: '2026-12-20', ownerId: 'sales',
        governance: {
          kind: 'external', poNumber: 'PO-CLM-1', confirmationFileIds: [poFileId],
          internalPurpose: '', receiver: '', paymentMethod: 'OA', depositPercent: null,
          paymentNote: 'OA 30', incoterm: 'FOB', deliveryPlace: '上海',
        },
        lines: [{ name: '大衣', style: 'SKU-1', img: 'coat', qty: 10, unit: '件', price: 100, fulfillmentMode: 'cmt', cmtIncludedItems: [] }],
      },
    })).receipt.result.orderId as string;
    await exec('sales', { type: 'order.governance.submit', payload: { orderId } });
    await exec('mgr1', { type: 'order.governance.decide', payload: { id: orderId, decision: 'approved', note: '批准主单' } }, { signature: TEST_SIGNATURE });
    const draftId = (await exec('sales', { type: 'platform.invoice.save', payload: { orderId, due: '2026-12-30', amount: 1000, note: 'CI' } })).receipt.result.id as string;
    const invoiceId = (await exec('sales', { type: 'platform.invoice.issue', payload: { id: draftId } })).receipt.result.invoiceId as string;
    const claimId = (await exec('sales', {
      type: 'platform.claim.create',
      payload: { orderId, invoiceId, problem: '包装破损申请折让', fileIds: [claimProofFileId] },
    })).receipt.result.id as string;
    const dispId = (await exec('sales', {
      type: 'platform.claim.disposition',
      payload: { claimId, kind: 'Allowance', amount: 100, quantity: 0, unit: '', returnDisposition: '', basis: '客户照片核实', fileIds: [claimProofFileId] },
    })).receipt.result.id as string;
    await exec('sales', { type: 'platform.claim.submit', payload: { id: dispId } });
    const reviewId = `claim:${dispId}`;

    // 原冻结审批人是 gm；gm 仍在职时，newgm 绝不可看到或审批
    expect((await repo.listReviews(companyActor('gm'))).find(r => r.id === reviewId)).toMatchObject({ canDecide: true, queueRole: 'primary' });
    expect((await repo.listReviews(companyActor('newgm'))).find(r => r.id === reviewId)).toBeUndefined();
    await expect(repo.decideReview(companyActor('newgm'), wid, reviewId, {
      requestId: 'claim-hijack', expectedRevision: db.workspaces.get(wid)!.revision, decision: 'approved', note: '越权',
    })).rejects.toMatchObject({ status: 404 });

    // gm 离职停用，公司指定 newgm 为新索赔总领导
    disableUser('gm');
    routingEnv.claimLeader = 'newgm';

    // newgm 立刻在审批中心看到，且能读取冻结证据附件
    const newgmReviews = await repo.listReviews(companyActor('newgm'));
    expect(newgmReviews.find(r => r.id === reviewId)).toMatchObject({ canDecide: true, queueRole: 'primary', reviewerIds: ['newgm'] });
    const evidence = await repo.reviewFile(companyActor('newgm'), wid, reviewId, claimProofFileId);
    expect(evidence.bytes.toString()).toBe('claim-evidence');

    // 安全底线：若申请人自己新获 aftersales:approve，仍绝不能自审
    setUserPermissions('sales', [...routingEnv.users.get('sales')!.permissions, 'aftersales:approve']);
    routingEnv.claimLeader = 'sales';
    await expect(repo.decideReview(companyActor('sales'), wid, reviewId, {
      requestId: 'claim-self', expectedRevision: db.workspaces.get(wid)!.revision, decision: 'approved', note: '自审',
    })).rejects.toMatchObject({ status: 404 });
    routingEnv.claimLeader = 'newgm';

    // newgm 合法批复，并执行生成共案贷项（验证 appendCommonCredit 与 reviewerId===decidedById 完整通过！）
    await repo.decideReview(companyActor('newgm'), wid, reviewId, {
      requestId: 'claim-fallback-approve', expectedRevision: db.workspaces.get(wid)!.revision, decision: 'approved', note: '接替核实通过',
    });
    const execRes = await exec('sales', { type: 'platform.claim.execute', payload: { id: dispId } });
    expect(execRes.receipt.result.creditId).toBeTruthy();
    // 审结后 newgm 在已处理列表仍可见自己批复的索赔单
    expect((await repo.listReviews(companyActor('newgm'))).find(r => r.id === reviewId)).toMatchObject({ status: 'approved', canDecide: false });
  });

  it('无撤回单据全员失活兜底：订单主单(含 organization 溯源+手写签字)、结案/超发/取消、报价、WIP承接、QC让步、盘点(手写签字) 全部可由新主管合法接替且严守安全底线', async () => {
    // 1. 订单主单（organization 模式，初始冻结 ['mgr1', 'gm']）
    const orderId = (await exec('sales', {
      type: 'order.create',
      payload: {
        type: 'garment', customerId: 'cust-1', season: 'AW26', currency: 'USD', due: '2026-12-20', ownerId: 'sales',
        governance: {
          kind: 'external', poNumber: 'PO-FALLBACK-1', confirmationFileIds: [poFileId],
          internalPurpose: '', receiver: '', paymentMethod: 'OA', depositPercent: null,
          paymentNote: 'OA 30', incoterm: 'FOB', deliveryPlace: '上海', overPercent: 0, shortPercent: 0,
        },
        lines: [
          { name: '大衣', style: 'SKU-1', img: 'coat', qty: 100, unit: '件', price: 100, fulfillmentMode: 'cmt', cmtIncludedItems: [] },
          { name: '大衣余量款', style: 'SKU-1B', img: 'coat', qty: 100, unit: '件', price: 100, fulfillmentMode: 'cmt', cmtIncludedItems: [] },
        ],
      },
    })).receipt.result.orderId as string;
    const orderSubmit = await exec('sales', { type: 'order.governance.submit', payload: { orderId } });
    const mainReviewId = orderSubmit.receipt.result.reviewId as string;

    // 仅 mgr1 停用、gm 仍有效：newgm 绝不可截批，gm 立即升为 primary
    disableUser('mgr1');
    routingEnv.orderMainByRequester.set('sales', { reviewerIds: ['mgr2', 'newgm'], departmentSnapshotId: 'dept-1' });
    routingEnv.deptChains.set('sales', ['mgr2', 'newgm']);
    expect((await repo.listReviews(companyActor('mgr2'))).find(r => r.id === mainReviewId)).toBeUndefined();
    expect((await repo.listReviews(companyActor('gm'))).find(r => r.id === mainReviewId)).toMatchObject({ canDecide: true, queueRole: 'primary' });

    // gm 也停用（冻结名单 ['mgr1', 'gm'] 全员失活！）→ mgr2 / newgm 立即接替！
    disableUser('gm');
    const mgr2Main = (await repo.listReviews(companyActor('mgr2'))).find(r => r.id === mainReviewId);
    expect(mgr2Main).toMatchObject({ canDecide: true, queueRole: 'primary', reviewerIds: ['mgr2', 'newgm'] });
    // 兜底场景下严禁申请人自审（即使路由误返回申请人）
    routingEnv.orderMainByRequester.set('sales', { reviewerIds: ['sales', 'mgr2', 'newgm'], departmentSnapshotId: 'dept-1' });
    await expect(repo.decideReview(companyActor('sales'), wid, mainReviewId, {
      requestId: 'main-self-fallback', expectedRevision: db.workspaces.get(wid)!.revision, decision: 'approved', note: '自批', signature: TEST_SIGNATURE,
    })).rejects.toMatchObject({ status: 404 });

    // mgr2 带手写签字合法批准主单，且签字正常归档可下载！
    const mainApproved = await repo.decideReview(companyActor('mgr2'), wid, mainReviewId, {
      requestId: 'main-fallback-approve', expectedRevision: db.workspaces.get(wid)!.revision, decision: 'approved', note: '新主管接替批准主单', signature: TEST_SIGNATURE,
    });
    expect(mainApproved.receipt.result.signatureId).toBeTruthy();
    const handledMain = (await repo.listReviews(companyActor('mgr2'))).find(r => r.id === mainReviewId)!;
    expect(handledMain.status).toBe('approved');
    expect(handledMain.signatureFileId).toBeTruthy();
    expect((await repo.reviewFile(companyActor('mgr2'), wid, mainReviewId, handledMain.signatureFileId!)).bytes.length).toBeGreaterThan(0);

    // 2. 超量出运、条目结案、取消订单：初始冻结 ['mgr2']，随后 mgr2 停用由 newgm 接替
    const lineId = db.workspaces.get(wid)!.state.orderLines.find((l: any) => l.orderId === orderId)!.id;
    routingEnv.deptChains.set('sales', ['mgr2']);
    const overReviewId = (await exec('sales', {
      type: 'order.governance.requestOverShip', payload: { orderId, lineId, quantity: 110, reason: '客户增订 10 件' },
    })).receipt.result.reviewId as string;

    // 同期提交报价偏差、WIP 在制承接、QC 让步、库存盘点（全部冻结给 ['mgr2']）
    const quoteId = (await exec('sales', {
      type: 'market.quotation.save',
      payload: {
        input: {
          customerId: 'cust-1', currency: 'USD', season: 'AW26', validUntil: '2026-12-30',
          deliveryTerms: 'FOB', paymentTerms: 'OA',
          lines: [{ productId: 'prod-1', sourceDevId: '', sourceVersionId: '', name: '大衣', style: 'SKU-1', specification: '', qty: '10', unit: '件', price: '70', cost: '80', amount: '700' }],
        },
      },
    })).receipt.result.id as string;
    const quoteReviewId = (await exec('sales', { type: 'market.quotation.submit', payload: { id: quoteId } })).receipt.result.reviewId as string;

    const poId = (await exec('sales', {
      type: 'fulfillment.procurement.save',
      payload: {
        orderId, lineId, kind: 'processing', supplierId: 'sup-1', description: '加工合同',
        quantity: 100, unit: '件', price: 20, currency: 'CNY', due: '2026-12-10', terms: '月结', destination: '上海仓', note: '', fileIds: [],
      },
    })).receipt.result.id as string;
    await exec('sales', { type: 'fulfillment.procurement.submit', payload: { id: poId } });
    await repo.decideReview(companyActor('mgr2'), wid, `procurement:${poId}`, {
      requestId: 'po-approve-mgr2', expectedRevision: db.workspaces.get(wid)!.revision, decision: 'approved', note: '批准加工', signature: TEST_SIGNATURE,
    });
    const branchId = db.workspaces.get(wid)!.state.productions.find((p: any) => p.sourcePurchaseId === poId)!.id;

    // WIP 在制承接
    await exec('sales', {
      type: 'fulfillment.production.intake',
      payload: { productionId: branchId, asOf: '2026-11-10', sourceName: '工厂', evidence: '已在产', fileIds: [], stage: 'cut', percent: 20, quantity: 20 },
    });
    const intakeRoundId = db.workspaces.get(wid)!.state.fulfillment.productionFacts.find((f: any) => f.productionId === branchId)!.intakes![0].id;
    const intakeReviewId = `production-intake:${intakeRoundId}`;

    // QC 让步接收
    await exec('sales', { type: 'fulfillment.production.plan', payload: { productionId: branchId, sizes: [{ size: 'M', quantity: 100 }] } });
    const qcTaskId = (await exec('sales', {
      type: 'fulfillment.qc.request',
      payload: {
        source: { kind: 'orderLine', orderId, lineId, productionId: branchId },
        domain: 'garment', kind: 'production', factory: '华东制衣厂', location: '杭州', contact: '李厂长', due: '2026-11-15',
      },
    })).receipt.result.id as string;
    await exec('qc1', { type: 'fulfillment.qc.claim', payload: { id: qcTaskId, domain: 'garment' } });
    await exec('qc1', {
      type: 'fulfillment.qc.report',
      payload: {
        id: qcTaskId, domain: 'garment', location: '杭州', result: 'reject', report: '轻微偏差', opinion: '待处置',
        reviewedAt: '2026-11-10T07:00:00Z', measurements: [], fileIds: [],
        sizeChecks: [{ size: 'M', inspected: 5, result: 'reject', evidence: '略偏' }],
      },
    });
    const qcDispId = (await exec('sales', {
      type: 'fulfillment.qc.dispose',
      payload: { id: qcTaskId, kind: 'concession', note: '客户同意', fileIds: [conFileId], scope: '轻微色差', customerEvidence: '邮件确认' },
    })).receipt.result.dispositionId as string;
    const qcReviewId = `qc-concession:${qcDispId}`;

    // 库存盘点调整
    const stockId = (await exec('sales', {
      type: 'fulfillment.stock.receiveOther',
      payload: { orderId, lineId, reason: 'leftover', source: '余料', name: '大衣', unit: '件', quantity: 10, warehouseId: 'wh-1', location: 'B-01', evidence: '入库' },
    })).receipt.result.id as string;
    const countId = (await exec('sales', {
      type: 'fulfillment.stock.count',
      payload: { warehouseId: 'wh-1', lines: [{ stockId, location: 'B-01', counted: 9 }], note: '盘亏 1 件' },
    })).receipt.result.id as string;
    const countReviewId = `stock-count:${countId}`;

    // 条目结案（使用独立第 2 条目，避免与第 1 条目的待批超发申请触发同条目互斥守卫）
    const closeLineId = db.workspaces.get(wid)!.state.orderLines.filter((l: any) => l.orderId === orderId)[1].id;
    const closeReviewId = (await exec('sales', {
      type: 'order.governance.closeLine', payload: { orderId, lineId: closeLineId, reason: '客户取消余量结案' },
    })).receipt.result.reviewId as string;

    // 另建一单测取消订单审批
    const order2Id = (await exec('sales', {
      type: 'order.create',
      payload: {
        type: 'garment', customerId: 'cust-1', season: 'AW26', currency: 'USD', due: '2026-12-20', ownerId: 'sales',
        governance: {
          kind: 'external', poNumber: 'PO-FALLBACK-2', confirmationFileIds: [poFileId],
          internalPurpose: '', receiver: '', paymentMethod: 'OA', depositPercent: null,
          paymentNote: 'OA 30', incoterm: 'FOB', deliveryPlace: '上海',
        },
        lines: [{ name: '大衣 2', style: 'SKU-2', img: 'coat', qty: 20, unit: '件', price: 100, fulfillmentMode: 'cmt', cmtIncludedItems: [] }],
      },
    })).receipt.result.orderId as string;
    await exec('sales', { type: 'order.governance.submit', payload: { orderId: order2Id } });
    await repo.decideReview(companyActor('mgr2'), wid, getMistReviewTasks(db.workspaces.get(wid)!.state).find(t => t.entityId === order2Id && t.status === 'pending')!.id, {
      requestId: 'order2-approve', expectedRevision: db.workspaces.get(wid)!.revision, decision: 'approved', note: '批准单2', signature: TEST_SIGNATURE,
    });
    const cancelReviewId = (await exec('sales', {
      type: 'order.governance.requestCancel', payload: { orderId: order2Id, reason: '客户撤单' },
    })).receipt.result.reviewId as string;

    // 现在 mgr2 离职停用（全部 7 条无撤回待审的冻结名单全员失活！），newgm 接任！
    disableUser('mgr2');
    routingEnv.deptChains.set('sales', ['newgm']);

    const visibleToNewGm = await repo.listReviews(companyActor('newgm'));
    for (const rid of [overReviewId, closeReviewId, cancelReviewId, quoteReviewId, intakeReviewId, qcReviewId, countReviewId]) {
      expect(visibleToNewGm.find(r => r.id === rid), `newgm should see ${rid}`).toMatchObject({ canDecide: true, queueRole: 'primary' });
    }

    // newgm 逐一合法批复全部 7 条无撤回单据（需手写签字的携带 TEST_SIGNATURE）
    await repo.decideReview(companyActor('newgm'), wid, overReviewId, { requestId: 'fb-over', expectedRevision: db.workspaces.get(wid)!.revision, decision: 'approved', note: '接替批超发', signature: TEST_SIGNATURE });
    await repo.decideReview(companyActor('newgm'), wid, closeReviewId, { requestId: 'fb-close', expectedRevision: db.workspaces.get(wid)!.revision, decision: 'approved', note: '接替批结案', signature: TEST_SIGNATURE });
    await repo.decideReview(companyActor('newgm'), wid, cancelReviewId, { requestId: 'fb-cancel', expectedRevision: db.workspaces.get(wid)!.revision, decision: 'approved', note: '接替批取消', signature: TEST_SIGNATURE });
    await repo.decideReview(companyActor('newgm'), wid, quoteReviewId, { requestId: 'fb-quote', expectedRevision: db.workspaces.get(wid)!.revision, decision: 'approved', note: '接替批报价' });
    await repo.decideReview(companyActor('newgm'), wid, intakeReviewId, { requestId: 'fb-intake', expectedRevision: db.workspaces.get(wid)!.revision, decision: 'approved', note: '接替批承接' });
    await repo.decideReview(companyActor('newgm'), wid, qcReviewId, { requestId: 'fb-qc', expectedRevision: db.workspaces.get(wid)!.revision, decision: 'approved', note: '接替批让步' });
    const countDecided = await repo.decideReview(companyActor('newgm'), wid, countReviewId, { requestId: 'fb-count', expectedRevision: db.workspaces.get(wid)!.revision, decision: 'approved', note: '接替批盘点', signature: TEST_SIGNATURE });
    expect(countDecided.receipt.result.signatureId).toBeTruthy();

    const finalState = db.workspaces.get(wid)!.state as MistState;
    expect(finalState.orders.find(o => o.id === order2Id)!.governance?.status).toBe('cancelled');
    expect(finalState.market.quotations.find(q => q.id === quoteId)!.approval?.status).toBe('approved');
    expect(finalState.fulfillment.stockCounts!.find(c => c.id === countId)!.state).toBe('approved');
  });

  it('多级付款审批全员失活兜底：一级已签人绝不可重签二级，新任总领导合法接替二级并完成签字终审', async () => {
    // 仅 mgr1 持 pay_lt5（无 pay_new_supplier），gm 持全部档位（首笔加签）
    setUserPermissions('mgr1', ['finance:read', 'finance:payment_request:approve', 'vouchers:approve:pay_lt5', 'orders:read', 'orders:write', 'procurement:approve', 'products:read']);
    routingEnv.deptChains.set('sales', ['mgr1']);
    routingEnv.claimLeader = 'gm';

    // 先批一单主单 + 采购 + 票据，提交首笔小额付款申请（需 pay_lt5 [mgr1] + pay_new_supplier [gm]）
    const orderId = (await exec('sales', {
      type: 'order.create',
      payload: {
        type: 'garment', customerId: 'cust-1', season: 'AW26', currency: 'USD', due: '2026-12-20', ownerId: 'sales',
        governance: {
          kind: 'external', poNumber: 'PO-PAY-1', confirmationFileIds: [poFileId],
          internalPurpose: '', receiver: '', paymentMethod: 'OA', depositPercent: null,
          paymentNote: 'OA 30', incoterm: 'FOB', deliveryPlace: '上海',
        },
        lines: [{ name: '大衣', style: 'SKU-1', img: 'coat', qty: 10, unit: '件', price: 100, fulfillmentMode: 'trims_cmt', cmtIncludedItems: [] }],
      },
    })).receipt.result.orderId as string;
    await exec('sales', { type: 'order.governance.submit', payload: { orderId } });
    await exec('mgr1', { type: 'order.governance.decide', payload: { id: orderId, decision: 'approved', note: '批主单' } }, { signature: TEST_SIGNATURE });
    const lineId = db.workspaces.get(wid)!.state.orderLines.find((l: any) => l.orderId === orderId)!.id;
    const poId = (await exec('sales', {
      type: 'fulfillment.procurement.save',
      payload: {
        orderId, lineId, kind: 'material', materialKind: 'trims', supplierId: 'sup-1', description: '辅料',
        quantity: 10, unit: '件', price: 100, currency: 'CNY', due: '2026-12-01', terms: '月结', destination: '上海仓', note: '', fileIds: [],
      },
    })).receipt.result.id as string;
    await exec('sales', { type: 'fulfillment.procurement.submit', payload: { id: poId } });
    await exec('mgr1', { type: 'fulfillment.procurement.decide', payload: { id: poId, decision: 'approved', note: '批采购' } }, { signature: TEST_SIGNATURE });
    const planId = (await exec('sales', {
      type: 'payable.plan.register',
      payload: { purchaseId: poId, stage: 'prepayment', amount: 1000, trigger: '合同签订', basis: '合同约定预付', due: '2026-11-30' },
    })).receipt.result.id as string;
    const reqId = (await exec('sales', {
      type: 'payable.request.submit',
      payload: { purpose: 'prepayment', planId, amount: 1000, reason: '首笔辅料预付款' },
    })).receipt.result.id as string;
    const reviewId = `payment:${reqId}`;

    // 1. mgr1 签完第一级 pay_lt5
    await repo.decideReview(companyActor('mgr1'), wid, reviewId, {
      requestId: 'pay-lvl1', expectedRevision: db.workspaces.get(wid)!.revision, decision: 'approved', note: '金额档核对通过', signature: TEST_SIGNATURE,
    });
    expect(db.workspaces.get(wid)!.state.payables!.requests!.find((r: any) => r.id === reqId)!.state).toBe('pending');

    // 2. gm 离职停用，即使给 mgr1 临时加授 pay_new_supplier 权限，mgr1 作为已签人也绝对不能重复签第二级！
    disableUser('gm');
    setUserPermissions('mgr1', [...routingEnv.users.get('mgr1')!.permissions, 'vouchers:approve:pay_new_supplier']);
    routingEnv.claimLeader = 'newgm';
    expect((await repo.listReviews(companyActor('mgr1'))).find(r => r.id === reviewId && r.canDecide)).toBeUndefined();
    await expect(repo.decideReview(companyActor('mgr1'), wid, reviewId, {
      requestId: 'pay-dup-review', expectedRevision: db.workspaces.get(wid)!.revision, decision: 'approved', note: '已签人经审批中心重签', signature: TEST_SIGNATURE,
    })).rejects.toMatchObject({ status: 404 });
    await expect(exec('mgr1', {
      type: 'payable.request.decide', payload: { id: reqId, decision: 'approved', note: '已签人尝试重签二级' },
    }, { signature: TEST_SIGNATURE })).rejects.toMatchObject({ code: 'FORBIDDEN' });

    // 3. 新任总领导 newgm 自动接替二级，审批中心可见并带手写签字完成终审！
    expect((await repo.listReviews(companyActor('newgm'))).find(r => r.id === reviewId)).toMatchObject({
      canDecide: true, queueRole: 'primary',
    });
    const lvl2 = await repo.decideReview(companyActor('newgm'), wid, reviewId, {
      requestId: 'pay-lvl2-fallback', expectedRevision: db.workspaces.get(wid)!.revision, decision: 'approved', note: '新总领导接替终批首笔加签', signature: TEST_SIGNATURE,
    });
    expect(lvl2.receipt.result.signatureId).toBeTruthy();
    expect(db.workspaces.get(wid)!.state.payables!.requests!.find((r: any) => r.id === reqId)!.state).toBe('approved');
  });

  it('采购承诺/变更与风险审批全员失活兜底 + 订单主单原申请人与冻结审批人全员离职时按部门快照解死锁', async () => {
    // 1. 订单主单提交时冻结给 ['mgr1']，之后原申请人 sales 与冻结审批人 mgr1 同时离职停用
    routingEnv.orderMainByRequester.set('sales', { reviewerIds: ['mgr1'], departmentSnapshotId: 'dept-1' });
    routingEnv.orderMainByDept.set('dept-1', { reviewerIds: ['mgr2'], departmentSnapshotId: 'dept-1' });
    const orderId = (await exec('sales', {
      type: 'order.create',
      payload: {
        type: 'garment', customerId: 'cust-1', season: 'AW26', currency: 'USD', due: '2026-12-20', ownerId: 'sales',
        governance: {
          kind: 'external', poNumber: 'PO-SNAP-1', confirmationFileIds: [poFileId],
          internalPurpose: '', receiver: '', paymentMethod: 'OA', depositPercent: null,
          paymentNote: 'OA 30', incoterm: 'FOB', deliveryPlace: '上海',
        },
        lines: [{ name: '大衣', style: 'SKU-1', img: 'coat', qty: 20, unit: '件', price: 100, fulfillmentMode: 'trims_cmt', cmtIncludedItems: [] }],
      },
    })).receipt.result.orderId as string;
    const orderReviewId = (await exec('sales', { type: 'order.governance.submit', payload: { orderId } })).receipt.result.reviewId as string;

    // 原审批人 mgr1 与申请人 sales 均停用：按原提交部门快照解析出 mgr2 接替，不死锁！
    disableUser('mgr1');
    disableUser('sales');
    routingEnv.orderMainByRequester.delete('sales');
    expect((await repo.listReviews(companyActor('mgr2'))).find(r => r.id === orderReviewId)).toMatchObject({
      canDecide: true, queueRole: 'primary',
    });
    await repo.decideReview(companyActor('mgr2'), wid, orderReviewId, {
      requestId: 'snap-fallback-approve', expectedRevision: db.workspaces.get(wid)!.revision, decision: 'approved', note: '按部门快照接替批准主单', signature: TEST_SIGNATURE,
    });
    expect(db.workspaces.get(wid)!.state.orders.find((o: any) => o.id === orderId)!.governance?.status).toBe('approved');

    // 2. 风险审批与采购审批：恢复 sales 在职，初始冻结给 ['gm']，之后 gm 停用由 newgm 接替
    registerUser('sales', {
      active: true,
      permissions: ['orders:read', 'orders:write', 'relations:read', 'relations:write', 'risk:read', 'procurement:read', 'procurement:write', 'suppliers:read', 'products:read'],
      departmentIds: ['dept-1'],
      businessAttributes: ['garment_business'],
    });
    routingEnv.deptChains.set('sales', ['gm']);
    const riskId = (await exec('sales', {
      type: 'platform.risk.save',
      payload: { orderId, title: '客户交付延期风险', level: 'critical', basis: '船期预警', owner: 'sales', type: 'delivery' },
    })).receipt.result.id as string;
    await exec('sales', { type: 'platform.risk.transition', payload: { id: riskId, state: 'Acknowledged', resolution: '已跟进' } });
    await exec('sales', { type: 'platform.risk.plan', payload: { id: riskId, plan: '改走空运', planDue: '2026-12-01' } });
    await exec('sales', { type: 'platform.risk.escalate', payload: { id: riskId, action: 'close', reason: '已获客户延期书面确认' } });
    const riskReviewId = getMistReviewTasks(db.workspaces.get(wid)!.state).find(t => t.kind === 'risk' && t.target.id === riskId)!.id;

    const lineId = db.workspaces.get(wid)!.state.orderLines.find((l: any) => l.orderId === orderId)!.id;
    const poId = (await exec('sales', {
      type: 'fulfillment.procurement.save',
      payload: {
        orderId, lineId, kind: 'material', materialKind: 'trims', supplierId: 'sup-1', description: '辅料包',
        quantity: 20, unit: '件', price: 10, currency: 'CNY', due: '2026-12-05', terms: '月结', destination: '上海仓', note: '', fileIds: [],
      },
    })).receipt.result.id as string;
    await exec('sales', { type: 'fulfillment.procurement.submit', payload: { id: poId } });
    const poReviewId = `procurement:${poId}`;

    // gm 停用，newgm 接替！
    disableUser('gm');
    routingEnv.deptChains.set('sales', ['newgm']);
    const newgmList = await repo.listReviews(companyActor('newgm'));
    expect(newgmList.find(r => r.id === riskReviewId)).toMatchObject({ canDecide: true, queueRole: 'primary' });
    expect(newgmList.find(r => r.id === poReviewId)).toMatchObject({ canDecide: true, queueRole: 'primary' });

    await repo.decideReview(companyActor('newgm'), wid, riskReviewId, {
      requestId: 'risk-fallback-approve', expectedRevision: db.workspaces.get(wid)!.revision, decision: 'approved', note: '接替批准关闭高风险',
    });
    const poApproved = await repo.decideReview(companyActor('newgm'), wid, poReviewId, {
      requestId: 'po-fallback-approve', expectedRevision: db.workspaces.get(wid)!.revision, decision: 'approved', note: '接替批准采购承诺', signature: TEST_SIGNATURE,
    });
    expect(poApproved.receipt.result.signatureId).toBeTruthy();
    expect(db.workspaces.get(wid)!.state.platform.risks.find((r: any) => r.id === riskId)!.state).toBe('Resolved');
    expect(db.workspaces.get(wid)!.state.fulfillment.purchases.find((p: any) => p.id === poId)!.state).toBe('approved');
  });

  it('合并采购单经 repo.execute 传入非首项子单 po2.id 退回与带签字批准（正常在职审批人 + 全员失活接替审批人），签字归档完整可查', async () => {
    // 准备含 2 条条目的已批准订单
    const orderId = (await exec('sales', {
      type: 'order.create',
      payload: {
        type: 'garment', customerId: 'cust-1', season: 'AW26', currency: 'USD', due: '2026-12-20', ownerId: 'sales',
        governance: {
          kind: 'external', poNumber: 'PO-BATCH-W38', confirmationFileIds: [poFileId],
          internalPurpose: '', receiver: '', paymentMethod: 'OA', depositPercent: null,
          paymentNote: 'OA 30', incoterm: 'FOB', deliveryPlace: '上海',
        },
        lines: [
          { name: '大衣 A', style: 'ST-A', img: 'coat', qty: 30, unit: '件', price: 100, fulfillmentMode: 'trims_cmt', cmtIncludedItems: [] },
          { name: '大衣 B', style: 'ST-B', img: 'coat', qty: 40, unit: '件', price: 120, fulfillmentMode: 'trims_cmt', cmtIncludedItems: [] },
        ],
      },
    })).receipt.result.orderId as string;
    await exec('sales', { type: 'order.governance.submit', payload: { orderId } });
    await exec('mgr1', { type: 'order.governance.decide', payload: { id: orderId, decision: 'approved', note: '批准主单' } }, { signature: TEST_SIGNATURE });
    const [lineA, lineB] = db.workspaces.get(wid)!.state.orderLines.filter((l: any) => l.orderId === orderId);

    // 1. 合并采购单 1：由 mgr1 针对第 2 项子单 po2.id 退回，修订重提后再针对 po2.id 带手写签字批准
    routingEnv.deptChains.set('sales', ['mgr1']);
    const batch1 = (await exec('sales', {
      type: 'fulfillment.procurement.saveBatch',
      payload: {
        kind: 'material', materialKind: 'trims', supplierId: 'sup-1', currency: 'CNY',
        due: '2026-12-05', terms: '月结', destination: '上海仓', note: '', fileIds: [],
        items: [
          { orderId, lineId: lineA.id, description: '辅料 A', quantity: 30, unit: '件', price: 5 },
          { orderId, lineId: lineB.id, description: '辅料 B', quantity: 40, unit: '件', price: 6 },
        ],
      },
    })).receipt.result;
    const [po1Id, po2Id] = batch1.ids as string[];
    expect(po1Id).not.toBe(po2Id);
    await exec('sales', { type: 'fulfillment.procurement.submit', payload: { id: po1Id } });

    // 传入非首项子单 po2.id 退回：不得因 subject 误退回 actor 本人而 403
    await exec('mgr1', { type: 'fulfillment.procurement.decide', payload: { id: po2Id, decision: 'rejected', note: '核减辅料单价' } });
    expect(db.workspaces.get(wid)!.state.fulfillment.purchases.filter((p: any) => p.groupId === batch1.groupId).map((p: any) => p.state)).toEqual(['rejected', 'rejected']);

    // 修订首项后重新提交，再由 mgr1 传入 po2.id 带手写签字批准
    const po1Record = db.workspaces.get(wid)!.state.fulfillment.purchases.find((p: any) => p.id === po1Id)!;
    await exec('sales', {
      type: 'fulfillment.procurement.save',
      payload: {
        id: po1Id, orderId, lineId: lineA.id, kind: 'material', materialKind: 'trims', supplierId: 'sup-1',
        description: po1Record.description, quantity: 30, unit: '件', price: 4.5, currency: 'CNY',
        due: '2026-12-05', terms: '月结', destination: '上海仓', note: '', fileIds: [],
      },
    });
    await exec('sales', { type: 'fulfillment.procurement.submit', payload: { id: po1Id } });
    const approved1 = await exec('mgr1', {
      type: 'fulfillment.procurement.decide',
      payload: { id: po2Id, decision: 'approved', note: '子单入口核对批准合并采购' },
    }, { signature: TEST_SIGNATURE });
    expect(approved1.receipt.result.signatureId).toBeTruthy();
    expect(approved1.receipt.result.reviewId).toBe(`procurement:${po1Id}`);
    const mgr1Handled = (await repo.listReviews(companyActor('mgr1'))).find(r => r.id === `procurement:${po1Id}`);
    expect(mgr1Handled).toMatchObject({ status: 'approved', canDecide: false });
    expect(mgr1Handled?.signatureFileId).toBeTruthy();
    expect((await repo.reviewFile(companyActor('mgr1'), wid, `procurement:${po1Id}`, mgr1Handled!.signatureFileId!)).bytes.length).toBeGreaterThan(0);

    // 2. 合并采购单 2：原冻结审批人 mgr1 全员停用，由接替审批人 newgm 通过 repo.execute 传入 po4.id 带手写签字批准
    const batch2 = (await exec('sales', {
      type: 'fulfillment.procurement.saveBatch',
      payload: {
        kind: 'material', materialKind: 'trims', supplierId: 'sup-1', currency: 'CNY',
        due: '2026-12-08', terms: '月结', destination: '上海仓', note: '', fileIds: [],
        items: [
          { orderId, lineId: lineA.id, description: '包装 A', quantity: 30, unit: '件', price: 2 },
          { orderId, lineId: lineB.id, description: '包装 B', quantity: 40, unit: '件', price: 2 },
        ],
      },
    })).receipt.result;
    const [po3Id, po4Id] = batch2.ids as string[];
    await exec('sales', { type: 'fulfillment.procurement.submit', payload: { id: po3Id } });

    disableUser('mgr1');
    routingEnv.deptChains.set('sales', ['newgm']);
    const approved2 = await exec('newgm', {
      type: 'fulfillment.procurement.decide',
      payload: { id: po4Id, decision: 'approved', note: '接替审批人从子单入口批准合并采购' },
    }, { signature: TEST_SIGNATURE });
    expect(approved2.receipt.result.signatureId).toBeTruthy();
    expect(approved2.receipt.result.reviewId).toBe(`procurement:${po3Id}`);
    expect(db.workspaces.get(wid)!.state.fulfillment.purchases.filter((p: any) => p.groupId === batch2.groupId).map((p: any) => p.state)).toEqual(['approved', 'approved']);
    const newgmHandled = (await repo.listReviews(companyActor('newgm'))).find(r => r.id === `procurement:${po3Id}`);
    expect(newgmHandled).toMatchObject({ status: 'approved', canDecide: false });
    expect(newgmHandled?.signatureFileId).toBeTruthy();
    expect((await repo.reviewFile(companyActor('newgm'), wid, `procurement:${po3Id}`, newgmHandled!.signatureFileId!)).bytes.length).toBeGreaterThan(0);
  });
});
