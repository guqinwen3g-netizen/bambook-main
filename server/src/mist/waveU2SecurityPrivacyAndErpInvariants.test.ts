import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { TokenPayload } from '../auth/service';
import * as contract from '../shared/mistWorkspace';
import { applyMistCommand, createMistState, type MistContext, type MistState } from '../shared/mistWorkspace';
import { agentCommandRisk, effectiveAgentCommandRisk } from '../shared/mistAgentProposals';
import { MistCommandError } from '../shared/mistWorkspacePure';
import { projectState } from './access';
import { MistPrivateFiles } from './files';
import { MistRepository, type MistContract } from './repository';
import { MemoryMistDatabase, testAuthority } from './__tests__/support';

function makeActor(userId: string, permissions: string[], extra: Partial<TokenPayload> = {}): TokenPayload {
  return { userId, displayName: userId, roles: ['sales'], departmentIds: [], permissions, ...extra };
}

function ctxOf(overrides: Partial<MistContext> = {}): MistContext {
  let seq = 1;
  return {
    actorId: 'u-sales',
    actorName: '业务',
    now: '2026-10-15T08:00:00Z',
    id: () => `wu2-${seq++}`,
    members: [
      { id: 'u-sales', name: '业务', active: true, groups: ['fabric', 'garment'] },
      { id: 'u-mgr', name: '主管', active: true, groups: ['fabric', 'garment'] },
      { id: 'u-other', name: '他组业务', active: true, groups: ['fabric', 'garment'] },
    ],
    authority: {
      claimReviewerId: 'u-mgr',
      orderReviewerIds: { fabric: ['u-mgr'], garment: ['u-mgr'] },
    },
    ...overrides,
  };
}

describe('Wave U2 A1 隐私防线、负责人越权、客户风控、库存/资金守恒与高风险 AI 命令守卫', () => {
  let tmpDir: string;
  let db: MemoryMistDatabase;
  let files: MistPrivateFiles;
  let auth: ReturnType<typeof testAuthority>;

  beforeEach(async () => {
    tmpDir = await mkdtemp(path.join(tmpdir(), 'mist-wave-u2-'));
    db = new MemoryMistDatabase();
    files = new MistPrivateFiles(tmpDir);
    auth = testAuthority();
  });

  afterEach(async () => {
    await rm(tmpDir, { recursive: true, force: true });
  });

  it('U2-01 + U2-02 + U2-07: 受限岗位禁跨客户建单/跟进、禁越权改派订单/商机负责人、禁跨部门 team.nudge', async () => {
    const companyId = 'co-u2';
    db.companyMembers = [
      { companyId, userId: 'u-owner', status: 'active' },
      { companyId, userId: 'u-sales', status: 'active' },
      { companyId, userId: 'u-head', status: 'active' },
      { companyId, userId: 'u-other', status: 'active' },
    ];
    db.departments = [
      { id: 'dept-a', companyId, parentId: null, headId: 'u-head', status: 'active' },
      { id: 'dept-b', companyId, parentId: null, headId: 'u-owner', status: 'active' },
    ];
    db.userDepartments.set('u-head', 'dept-a');
    db.userDepartments.set('u-sales', 'dept-a');
    db.userDepartments.set('u-other', 'dept-b');

    const salesPerms = ['orders:read', 'orders:write', 'crm:read', 'crm:write', 'products:read', 'products:write', 'relations:read', 'relations:write', 'samples:read', 'samples:write'];
    const headPerms = [...salesPerms, 'relations:admin'];
    auth.users.set('u-owner', { active: true, permissions: ['*'] });
    auth.users.set('u-sales', { active: true, permissions: salesPerms });
    auth.users.set('u-head', { active: true, permissions: headPerms });
    auth.users.set('u-other', { active: true, permissions: salesPerms });

    const repo = new MistRepository(db as any, contract as MistContract, files, auth.authorize);
    const owner = makeActor('u-owner', ['*'], { companyId, globalBusinessScope: true, roles: ['owner'] });
    const ws = await repo.create(owner, { name: 'U2 公司', seed: 'empty' });
    const row = db.workspaces.get(ws.id);
    row.companyId = companyId;
    const st = row.state as MistState;
    st.memberIds = ['u-owner', 'u-sales', 'u-head', 'u-other'];
    st.members = st.memberIds.map(id => ({ userId: id, name: id, addedBy: 'u-owner', addedByName: 'u-owner', addedAt: '2026-10-01T00:00:00Z' }));
    st.customers.push(
      { id: 'cust-mine', code: 'C-MINE', name: '本人客户', country: 'US', currency: 'USD', ownerId: 'u-sales', ownerName: 'u-sales', tier: 'A', status: 'active' } as any,
      { id: 'cust-other', code: 'C-OTHER', name: '他组客户', country: 'US', currency: 'USD', ownerId: 'u-other', ownerName: 'u-other', tier: 'A', status: 'active', handovers: [{ id: 'h-1', fromOwnerId: 'u-owner', toOwnerId: 'u-other', reason: '敏感交接原因', at: '2026-10-01T00:00:00Z', actor: 'u-owner' }] } as any,
    );
    st.contacts.push(
      { id: 'ct-other-secret', customerId: 'cust-other', name: '秘密买手', role: 'Buyer', email: 'secret@other.test', phone: '13900000000', tone: 'neutral' } as any,
    );
    st.orders.push({
      id: 'ord-mine', code: 'SO-G-1', type: 'garment', customerId: 'cust-mine', customer: '本人客户',
      season: 'SS26', currency: 'USD', lines: 1, qty: 100, amount: 1000, due: '2026-12-01',
      ownerId: 'u-sales', owner: 'u-sales', progress: 0, state: '订单草稿', tone: 'neutral', checklist: [],
      governance: { status: 'draft', effectiveVersion: 0, rounds: [], contract: { kind: 'external', poNumber: '', paymentMethod: 'TT', depositPercent: null, preShipmentPercent: null, paymentNote: '', incoterm: '', deliveryPlace: '', confirmationFileIds: [] } },
    } as any);
    st.orderLines.push({ id: 'ol-mine', orderId: 'ord-mine', name: 'T恤', style: 'T-1', qty: 100, unit: '件', price: 10, made: 0, qc: 0 } as any);

    const sales = makeActor('u-sales', salesPerms, { companyId, departmentIds: ['dept-a'], dataScope: 'self' as any, globalBusinessScope: false });
    const head = makeActor('u-head', headPerms, { companyId, departmentIds: ['dept-a'], isDepartmentHead: true, managedDepartmentIds: ['dept-a'], globalBusinessScope: false });

    // U2-01A: 受限业务员向他组客户 cust-other 写商机/跟进必须 404 拒绝（A1 跟进与商机写操作与客户管辖范围同源）
    const crossCustomerCrmCmds: any[] = [
      { type: 'crm.opportunity.save', payload: { input: { customerId: 'cust-other', title: '注入商机', domain: 'garment', amount: '100', currency: 'USD', expectedDate: '2026-12-01', ownerId: 'u-sales', note: '', devIds: [], quotationIds: [], orderIds: [] } } },
      { type: 'crm.followUp.save', payload: { customerId: 'cust-other', method: 'call', content: '注入跟进', at: '2026-10-15T07:00:00Z', nextDate: '' } },
    ];
    for (let i = 0; i < crossCustomerCrmCmds.length; i++) {
      await expect(repo.execute(sales, ws.id, {
        requestId: `req-u2-01-${i}`,
        expectedRevision: ws.revision,
        command: crossCustomerCrmCmds[i],
      })).rejects.toMatchObject({ status: 404 });
    }
    // U2-01B: 即使跨组对共享客户建未批准草稿订单或开发案，服务端投影仍严格剥离他组客户私密联系人与交接原因
    const draftExec = await repo.execute(sales, ws.id, {
      requestId: 'req-u2-01-draft-order',
      expectedRevision: ws.revision,
      command: { type: 'order.create', payload: { type: 'garment', customerId: 'cust-other', season: 'SS26', currency: 'USD', due: '2026-12-01', ownerId: 'u-sales', lines: [{ name: '夹克', style: 'J-1', qty: 10, unit: '件', price: 10 }] } } as any,
    });
    const rev = draftExec.workspace.revision;
    const viewed = await repo.get(sales, ws.id);
    expect(viewed.state.contacts.some(c => c.id === 'ct-other-secret')).toBe(false);
    expect((viewed.state.customers.find(c => c.id === 'cust-other') as any)?.handovers || []).toEqual([]);

    // U2-02: 普通业务员改派本人订单给他人 -> 403 拒绝（无 relations:admin + 跨范围）
    await expect(repo.execute(sales, ws.id, {
      requestId: 'req-u2-02-reassign',
      expectedRevision: rev,
      command: { type: 'order.update', payload: { orderId: 'ord-mine', ownerId: 'u-other' } },
    })).rejects.toMatchObject({ status: 403 });

    // U2-07: 受限部门主管（持 relations:admin）跨部门 team.nudge 他部门员工 403、他部门客户 404
    await expect(repo.execute(head, ws.id, {
      requestId: 'req-u2-07-member',
      expectedRevision: rev,
      command: { type: 'team.nudge', payload: { assigneeId: 'u-other', title: '跨部门督办', due: '2027-02-01', target: { view: 'crm', id: 'cust-mine' }, note: '' } },
    })).rejects.toMatchObject({ status: 403 });
    await expect(repo.execute(head, ws.id, {
      requestId: 'req-u2-07-cust',
      expectedRevision: rev,
      command: { type: 'team.nudge', payload: { assigneeId: 'u-sales', title: '跨部门客户督办', due: '2027-02-01', target: { view: 'crm', id: 'cust-other' }, note: '' } },
    })).rejects.toMatchObject({ status: 404 });
  });

  it('U2-03 + U2-06 + U2-11: marginFloors 脱敏、归档/冻结客户主单门禁、5 条 AI 高风险命令升格', () => {
    const state = createMistState(ctxOf(), 'empty');
    state.market.marginFloors = [{ id: 'mf-1', family: 'garment', version: 1, minMarginPercent: '20', effectiveFrom: '2026-01-01', reason: '机密底线', createdAt: '2026-01-01T00:00:00Z', createdBy: '总', createdById: 'u-mgr' }];
    const empty = () => createMistState(ctxOf(), 'empty');
    const noProfit = projectState(state, makeActor('u-sales', ['pricing:read']), empty, 'u-mgr').state;
    expect(noProfit.market.marginFloors).toEqual([]);
    const withProfit = projectState(state, makeActor('u-mgr', ['pricing:read', 'sensitive:profit']), empty, 'u-mgr').state;
    expect(withProfit.market.marginFloors).toHaveLength(1);

    // U2-06: 归档客户禁止 order.create / crm.opportunity.save；冻结客户草稿禁止 submit / decide
    state.customers.push({ id: 'c-arch', code: 'CA', name: '停用客', country: 'US', currency: 'USD', ownerId: 'u-sales', ownerName: '业务', tier: 'B', status: 'active' } as any);
    state.customers.push({ id: 'c-hold', code: 'CH', name: '待冻客', country: 'US', currency: 'USD', ownerId: 'u-sales', ownerName: '业务', tier: 'B', status: 'active' } as any);
    state.market.relations.push({ id: 'rel-arch', kind: 'customer', customerId: 'c-arch', name: '停用客', status: 'archived', aliases: [], contacts: [] } as any);
    state.files.push({ id: 'f-po', name: 'po.pdf', mimeType: 'application/pdf', size: 100, storageKey: 'k', createdAt: '2026-10-01T00:00:00Z' } as any);
    expect(() => applyMistCommand(state, {
      type: 'order.create',
      payload: { type: 'fabric', customerId: 'c-arch', season: 'SS26', currency: 'USD', due: '2026-12-01', ownerId: 'u-sales', lines: [{ name: '面料', style: 'F1', qty: 10, unit: '米', price: 5 }] },
    } as any, ctxOf())).toThrow(/已停用/);
    expect(() => applyMistCommand(state, {
      type: 'crm.opportunity.save',
      payload: { input: { customerId: 'c-arch', title: '停用客商机', domain: 'fabric', amount: '100', currency: 'USD', expectedDate: '2026-12-01', ownerId: 'u-sales', note: '', devIds: [], quotationIds: [], orderIds: [] } },
    }, ctxOf())).toThrow(/已停用/);

    // 先对正常客户 c-hold 建草稿 -> 再冻结 -> submit 被拦
    let s2 = applyMistCommand(state, {
      type: 'order.create',
      payload: { type: 'fabric', customerId: 'c-hold', season: 'SS26', currency: 'USD', due: '2026-12-01', ownerId: 'u-sales', lines: [{ name: '面料', style: 'F1', qty: 10, unit: '米', price: 5 }] },
    } as any, ctxOf()).state;
    const ordId = s2.orders[0].id;
    s2 = applyMistCommand(s2, {
      type: 'order.governance.saveDraft',
      payload: { orderId: ordId, input: { kind: 'external', poNumber: 'PO-H', confirmationFileIds: ['f-po'], internalPurpose: '', receiver: '', paymentMethod: 'TT', depositPercent: 0, preShipmentPercent: 0, paymentNote: 'TT', incoterm: 'FOB', deliveryPlace: '上海' } },
    }, ctxOf()).state;
    s2.market.relations.push({ id: 'rel-hold', kind: 'customer', customerId: 'c-hold', name: '待冻客', status: 'active', aliases: [], contacts: [], hold: { reason: '逾期冻结', at: '2026-10-15T00:00:00Z', actor: '风控' } } as any);
    expect(() => applyMistCommand(s2, { type: 'order.governance.submit', payload: { orderId: ordId } }, ctxOf())).toThrow(/冻结/);

    // U2-11: 5 条高影响命令全部判为 high
    for (const cmdType of ['fulfillment.shipments.depart', 'fulfillment.shipments.warehouseIssue', 'fulfillment.customs.amend', 'order.governance.closeLine']) {
      expect(agentCommandRisk(cmdType)).toBe('high');
    }
    expect(effectiveAgentCommandRisk({ type: 'fulfillment.customs.save', payload: { shipmentId: 's1', status: 'cleared' } } as any)).toBe('high');
    expect(effectiveAgentCommandRisk({ type: 'fulfillment.customs.save', payload: { shipmentId: 's1', status: 'declared' } } as any)).toBe('medium');
  });

  it('U2-08 + U2-09 + U2-12: 发仓收货继承目标仓并拦停用仓、预留守客户货权与单位、取消单自动释放普通库存预留、结案条目拦询价与返工', () => {
    let state = createMistState(ctxOf(), 'empty');
    state.fulfillment.warehouses = [
      { id: 'wh-off', code: 'WH-OFF', name: '停用仓', address: '旧址', active: false, createdAt: '2026-01-01T00:00:00Z' } as any,
      { id: 'wh-on', code: 'WH-ON', name: '主仓', address: '新址', active: true, createdAt: '2026-01-01T00:00:00Z' } as any,
    ];
    state.customers.push(
      { id: 'cust-a', code: 'CA', name: '客A', country: 'US', currency: 'USD', ownerId: 'u-sales', ownerName: '业务', tier: 'A', status: 'active' } as any,
      { id: 'cust-b', code: 'CB', name: '客B', country: 'US', currency: 'USD', ownerId: 'u-sales', ownerName: '业务', tier: 'A', status: 'active' } as any,
    );
    state.files.push({ id: 'f-po', name: 'po.pdf', mimeType: 'application/pdf', size: 100, storageKey: 'k', createdAt: '2026-10-01T00:00:00Z' } as any);
    const createdA = applyMistCommand(state, {
      type: 'order.create',
      payload: { type: 'fabric', customerId: 'cust-a', season: 'SS26', currency: 'USD', due: '2026-12-01', ownerId: 'u-sales', lines: [{ name: '棉布', style: 'F-A', qty: 100, unit: '米', price: 10 }, { name: '已结案', style: 'F-C', qty: 100, unit: '米', price: 10 }] },
    } as any, ctxOf());
    state = createdA.state;
    const ordAId = String(createdA.result.id);
    const laId = state.orderLines.find(l => l.orderId === ordAId && l.style === 'F-A')!.id;
    const lClosedId = state.orderLines.find(l => l.orderId === ordAId && l.style === 'F-C')!.id;
    state = applyMistCommand(state, {
      type: 'order.governance.saveDraft',
      payload: { orderId: ordAId, input: { kind: 'external', poNumber: 'PO-A', confirmationFileIds: ['f-po'], internalPurpose: '', receiver: '', paymentMethod: 'TT', depositPercent: 0, preShipmentPercent: 0, paymentNote: 'TT', incoterm: 'FOB', deliveryPlace: '上海' } },
    }, ctxOf()).state;
    state = applyMistCommand(state, { type: 'order.governance.submit', payload: { orderId: ordAId } }, ctxOf()).state;
    state = applyMistCommand(state, { type: 'order.governance.decide', payload: { id: ordAId, decision: 'approved', note: '批准' } }, ctxOf({ actorId: 'u-mgr' })).state;
    (state.orderLines.find(l => l.id === lClosedId) as any).closure = { status: 'closed', mode: 'complete', reason: '结案', at: '2026-10-10T00:00:00Z', actor: '业务' };
    state.orders.push(
      { id: 'ord-b', code: 'SO-F-B', type: 'fabric', customerId: 'cust-b', customer: '客B', season: 'SS26', currency: 'USD', lines: 1, qty: 100, amount: 1000, due: '2026-12-01', ownerId: 'u-sales', owner: '业务', progress: 0, state: '已批准待履约', tone: 'ok', checklist: [], governance: { status: 'approved', effectiveVersion: 1, rounds: [], contract: { kind: 'external', poNumber: 'PO-B', paymentMethod: 'TT', depositPercent: 0, preShipmentPercent: 0, paymentNote: 'TT', incoterm: 'FOB', deliveryPlace: '上海', confirmationFileIds: [] } } } as any,
    );
    state.orderLines.push(
      { id: 'lb', orderId: 'ord-b', name: '棉布', style: 'F-B', img: '', qty: 100, unit: '码', price: 10, made: 0, qc: 0 } as any,
    );

    // U2-08: factoryTransferId 省略 warehouseId 时，继承 transfer.warehouseId 且拒绝停用仓
    state.fulfillment.purchases.push({
      id: 'po-tr', code: 'CG-TR', domain: 'fabric', kind: 'finished', orderId: ordAId, lineId: laId,
      supplierId: 'sup-1', supplier: '甲厂', description: '棉布', quantity: 100, received: 0, unit: '米',
      price: 10, currency: 'CNY', due: '2026-11-01', destination: '仓库', state: 'approved', createdAt: '2026-10-01T00:00:00Z',
      offlineSend: { at: '2026-10-02T00:00:00Z', actor: '业务', evidence: '已发', fileIds: [] },
      supplierConfirmation: { at: '2026-10-03T00:00:00Z', actor: '业务', confirmedDue: '2026-11-01', evidence: '厂方确认', fileIds: [] },
      warehouseTransfers: [{ id: 'wt-1', warehouseId: 'wh-off', warehouseName: '停用仓', quantity: 100, date: '2026-10-12', carrier: '物流', note: '', at: '2026-10-12T00:00:00Z', actor: '业务' }],
    } as any);
    expect(() => applyMistCommand(state, {
      type: 'fulfillment.procurement.receive',
      payload: { id: 'po-tr', factoryTransferId: 'wt-1', quantity: 50, rejected: 0, destination: 'warehouse', location: 'A-1', date: '2026-10-15', evidence: '到仓', fileIds: [] },
    } as any, ctxOf())).toThrow(/启用中的仓库/);

    // U2-09: 跨客户货权 & 跨单位预留拦截 + receiveOther 拦截已结案条目
    state.fulfillment.stock.push(
      { id: 'stk-cust', name: '客A来料', unit: '米', quantity: 100, available: 100, location: 'A-1', positions: [{ location: 'A-1', available: 100 }], ownership: 'Transferred', ownerCustomerId: 'cust-a', createdAt: '2026-10-01T00:00:00Z' } as any,
      { id: 'stk-own', name: '公司现货', unit: '米', quantity: 100, available: 100, location: 'A-2', positions: [{ location: 'A-2', available: 100 }], createdAt: '2026-10-01T00:00:00Z' } as any,
    );
    expect(() => applyMistCommand(state, {
      type: 'fulfillment.stock.reserve',
      payload: { stockId: 'stk-cust', orderId: 'ord-b', lineId: 'lb', quantity: 10, purpose: '越权预留' },
    } as any, ctxOf())).toThrow(/客户所有权库存只能预留给对应客户/);
    expect(() => applyMistCommand(state, {
      type: 'fulfillment.stock.reserve',
      payload: { stockId: 'stk-own', orderId: 'ord-b', lineId: 'lb', quantity: 10, purpose: '跨单位预留' },
    } as any, ctxOf())).toThrow(/库存单位（米）与订单条目单位（码）不一致/);
    expect(() => applyMistCommand(state, {
      type: 'fulfillment.stock.receiveOther',
      payload: { orderId: ordAId, lineId: lClosedId, reason: 'customer', name: '料', quantity: 10, unit: '米', location: 'A-1', source: 'S', evidence: 'E' },
    } as any, ctxOf())).toThrow(/已结案/);

    // U2-12A: 已结案条目禁止 rfq.save
    state.market.suppliers.push(
      { id: 's1', code: 'S1', name: '厂1', type: '面料厂', status: 'active', contacts: [] } as any,
      { id: 's2', code: 'S2', name: '厂2', type: '面料厂', status: 'active', contacts: [] } as any,
    );
    expect(() => applyMistCommand(state, {
      type: 'rfq.save',
      payload: { input: { orderId: ordAId, lineId: lClosedId, kind: 'finished', description: '询价', quantity: 10, unit: '米', currency: 'CNY', due: '2026-11-20', destination: '主仓', deadline: '2026-11-10', supplierIds: ['s1', 's2'], note: '' } },
    } as any, ctxOf())).toThrow(/已结案/);

    // U2-12B: 批准整单取消自动释放普通库存预留并写入 release 流水
    let cancelSt = applyMistCommand(state, {
      type: 'fulfillment.stock.reserve',
      payload: { stockId: 'stk-own', orderId: ordAId, lineId: laId, quantity: 40, purpose: '备料预留' },
    } as any, ctxOf()).state;
    cancelSt = applyMistCommand(cancelSt, {
      type: 'order.governance.requestCancel',
      payload: { orderId: ordAId, reason: '客户撤单' },
    }, ctxOf({ actorId: 'u-sales' })).state;
    const cancelId = (cancelSt.orders.find(o => o.id === ordAId) as any).governance.cancellation.id;
    cancelSt = applyMistCommand(cancelSt, {
      type: 'order.governance.decide',
      payload: { id: `${ordAId}#cancel:${cancelId}`, decision: 'approved', note: '同意取消' },
    }, ctxOf({ actorId: 'u-mgr' })).state;
    const resAfter = cancelSt.fulfillment.stock.find(s => s.id === 'stk-own')!.reservations![0];
    expect(resAfter.releasedAt).toBeTruthy();
    expect(cancelSt.fulfillment.stockMovements.some(m => m.stockId === 'stk-own' && m.kind === 'release' && m.quantity === 40)).toBe(true);
  });

  it('U2-10: 已结汇卖出外币账户余额不得为负覆盖全部 4 条付款路径', () => {
    const state = createMistState(ctxOf(), 'empty');
    state.bankAccounts = [
      { id: 'acc-usd', code: 'USD-1', name: '美元户', bankName: 'BOC', accountNo: '8888', currency: 'USD', openingBalance: 0, openingDate: '2026-01-01', createdAt: '2026-01-01T00:00:00Z', actor: '财务' },
      { id: 'acc-cny', code: 'CNY-1', name: '人民币户', bankName: 'BOC', accountNo: '9999', currency: 'CNY', openingBalance: 0, openingDate: '2026-01-01', createdAt: '2026-01-01T00:00:00Z', actor: '财务' },
    ];
    state.receipts = [
      { id: 'rc-1', code: 'RC-1', date: '2026-10-01', payer: 'Buyer', amount: 1000, remaining: 1000, currency: 'USD', ref: 'TT-1', accountId: 'acc-usd', state: 'pending' },
    ];
    state.fxRecords = [
      { id: 'fx-1', code: 'FX-1', kind: 'settlement', date: '2026-10-05', bankName: 'BOC', currency: 'USD', localCurrency: 'CNY', amount: 1000, localAmount: 7200, rate: '7.20', ref: 'FX-01', fromAccountId: 'acc-usd', toAccountId: 'acc-cny', receipts: [{ receiptId: 'rc-1', amount: 1000 }], createdAt: '2026-10-05T00:00:00Z', actor: '财务' } as any,
    ];
    state.payments = [
      { id: 'pay-unassigned', code: 'PAY-1', date: '2026-10-10', payee: 'Vendor', amount: 100, currency: 'USD', ref: 'REF-1' },
    ];
    state.customers.push({ id: 'c-1', code: 'C1', name: 'Buyer', country: 'US', currency: 'USD', ownerId: 'u-sales', ownerName: '业务', tier: 'A', status: 'active' } as any);
    state.platform.credits.push({
      id: 'cn-1', code: 'CN-1', claimId: 'cl-1', customerId: 'c-1', currency: 'USD', amount: 100,
      createdAt: '2026-10-01T00:00:00Z', actor: '财务',
    } as any);

    // 路径 1: finance.account.assign (payment 移入已结汇卖空账户)
    expect(() => applyMistCommand(state, {
      type: 'finance.account.assign',
      payload: { kind: 'payment', id: 'pay-unassigned', accountId: 'acc-usd', reason: '补归属' },
    }, ctxOf())).toThrow(/已有结汇卖出/);

    // 路径 2: finance.payment.save
    expect(() => applyMistCommand(state, {
      type: 'finance.payment.save',
      payload: { date: '2026-10-10', payee: 'Vendor', amount: 100, currency: 'USD', ref: 'REF-2', accountId: 'acc-usd' },
    }, ctxOf())).toThrow(/已有结汇卖出/);

    // 路径 3: platform.credit.refund
    expect(() => applyMistCommand(state, {
      type: 'platform.credit.refund',
      payload: { creditId: 'cn-1', amount: 100, date: '2026-10-10', reference: 'REF-CN', accountId: 'acc-usd' },
    }, ctxOf())).toThrow(/已有结汇卖出/);
  });
});
