import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import {
  applyMistCommand,
  createMistState,
  mistCommandPermission,
  type MistCommand,
  type MistContext,
  type MistState,
} from './mistWorkspace';
import {
  readSampleRequests,
  sampleRequestCommandExtraPermissions,
  sampleRequestCommandPermission,
} from './mistSampleRequests';
import { fulfillmentCommandExtraPermissions, SAMPLE_ROOM_WRITE_SCOPE } from './mistFulfillment';
import { withTestFactories } from './__tests__/utils/devFactories';
import { scopedTargetViolation, type MistDataScope } from './mistDataScopeCore';
import { MistRepository, type MistContract } from '../mist/repository';
import { MistPrivateFiles } from '../mist/files';
import { MemoryMistDatabase, testAuthority } from '../mist/__tests__/support';
import { getDefaultScopeListForRole, SYSTEM_ROLE_IDS } from '../_shared/rolePermissionMatrix';

function domainFixture() {
  let seq = 0;
  const ctx: MistContext = {
    id: () => `w39-${++seq}`,
    now: '2026-11-10T04:00:00Z',
    actorName: '业务-王',
    actorId: 'sales',
    can: (scope: string) => scope === 'products:write' || scope === 'sample:room:write',
    members: [
      { id: 'sales', name: '业务-王', active: true, groups: ['fabric', 'garment'] },
      { id: 'room', name: '样品员-李', active: true, groups: ['fabric', 'garment'] },
    ],
  } as MistContext;
  let state = createMistState(ctx, 'empty');
  state.customers.push({
    id: 'c1',
    code: 'C01',
    name: 'Nordic Wear AB',
    country: 'SE',
    city: 'Stockholm',
    industry: 'Apparel',
    owner: '业务-王',
    ownerId: 'sales',
    grade: 'A',
    currency: 'USD',
    terms: 'T/T',
    incoterm: 'FOB',
    categories: 'Garment',
    creditLimit: 50000,
    since: '2025-01-01',
  });
  state.market.relations.push({
    id: 'rel-c1',
    name: 'Nordic Wear AB',
    category: 'Customer',
    customerId: 'c1',
    supplierId: '',
    country: 'SE',
    address: 'Stockholm',
    aliases: [],
    status: 'active',
    contacts: [],
    fileIds: [],
    note: '',
    createdAt: ctx.now,
    updatedAt: ctx.now,
  });
  state.files.push(
    { id: 'file-1', name: 'doc1.pdf', mimeType: 'application/pdf', size: 100, storageKey: 'k1', createdAt: ctx.now },
    { id: 'file-2', name: 'doc2.pdf', mimeType: 'application/pdf', size: 200, storageKey: 'k2', createdAt: ctx.now },
  );
  state.orders.push({
    id: 'ord-open',
    code: 'SO-G-26-001',
    type: 'garment',
    customerId: 'c1',
    customer: 'Nordic Wear AB',
    season: 'AW26',
    lines: 1,
    qty: 100,
    amount: 5000,
    currency: 'USD',
    due: '2026-12-20',
    progress: 0,
    state: '已批准待履约',
    tone: 'ok',
    owner: '业务-王',
    ownerId: 'sales',
    img: '',
    checklist: [],
    handoffAt: null,
    createdAt: ctx.now,
    updatedAt: ctx.now,
    governance: {
      status: 'approved',
      effectiveVersion: 1,
      contract: {
        poNumber: 'PO-1',
        incoterm: 'FOB',
        deliveryPlace: 'Shanghai',
        paymentTerms: 'T/T',
        kind: 'external',
      },
      rounds: [],
    } as any,
  });

  const run = (command: { type: string; payload: unknown }, override: Partial<MistContext> = {}) => {
    const res = applyMistCommand(state, command as MistCommand, { ...ctx, ...override });
    state = res.state;
    return res.result as Record<string, any>;
  };

  const sampleId = run({
    type: 'fulfillment.samples.create',
    payload: {
      name: '精纺羊毛双面呢',
      category: '面料',
      form: '剪样',
      quantity: 10,
      unit: '份',
      location: 'A1',
      size: '',
      color: 'Navy',
      source: { kind: 'manual', description: '样品间现货' },
      fileIds: [],
      note: '',
    },
  }).id as string;

  return {
    ctx,
    sampleId,
    run,
    get state() {
      return state;
    },
    set state(next: MistState) {
      state = next;
    },
  };
}

describe('W39-1.1 索样申请据单寄出权限、风控、行级隔离与驳回待办闭环', () => {
  it('命令权限与扩展权限准确区分 sample.request.fulfill 所需的双权限', () => {
    expect(sampleRequestCommandPermission({ type: 'sample.request.save', payload: {} as any })).toBe('products:write');
    expect(sampleRequestCommandPermission({ type: 'sample.request.fulfill', payload: {} as any })).toBe('products:write');
    expect(sampleRequestCommandPermission({ type: 'sample.request.cancel', payload: {} as any })).toBe('products:write');
    expect(sampleRequestCommandPermission({ type: 'sample.request.invoice', payload: {} as any })).toBe('products:write');
    expect(() => mistCommandPermission({ type: 'sample.request.unknown', payload: {} } as any)).toThrow('未知索样操作');

    expect(sampleRequestCommandExtraPermissions({ type: 'sample.request.fulfill' })).toEqual(['sample:room:write']);
    expect(sampleRequestCommandExtraPermissions({ type: 'sample.request.save' })).toEqual([]);
    expect(sampleRequestCommandExtraPermissions({ type: 'sample.request.cancel' })).toEqual([]);
    expect(sampleRequestCommandExtraPermissions({ type: 'sample.request.invoice' })).toEqual([]);
  });

  it('命令层 ctx.can 强验 products:write + sample:room:write 双权限，缺任一原子拒单', () => {
    const f = domainFixture();
    const id = f.run({
      type: 'sample.request.save',
      payload: {
        customerId: 'c1',
        description: '羊毛呢剪样',
        quantity: 2,
        unit: '份',
        recipient: 'Anna',
        address: 'Stockholm',
        neededBy: '2026-11-20',
      },
    }).id as string;

    const before = structuredClone(f.state);
    expect(() =>
      f.run(
        { type: 'sample.request.fulfill', payload: { id, sampleId: f.sampleId, quantity: 2, complete: true } },
        { can: (scope: string) => scope === 'products:write' },
      ),
    ).toThrow(/样品间办理权限/);
    expect(f.state).toEqual(before);

    expect(() =>
      f.run(
        { type: 'sample.request.fulfill', payload: { id, sampleId: f.sampleId, quantity: 2, complete: true } },
        { can: (scope: string) => scope === 'sample:room:write' },
      ),
    ).toThrow(/产品开发编辑/);
    expect(f.state).toEqual(before);

    f.run(
      { type: 'sample.request.fulfill', payload: { id, sampleId: f.sampleId, quantity: 2, complete: true } },
      { can: (scope: string) => scope === 'products:write' || scope === 'sample:room:write' },
    );
    expect(readSampleRequests(f.state).find(r => r.id === id)!.state).toBe('sent');
    expect(f.state.fulfillment.samples.find(s => s.id === f.sampleId)!.available).toBe(8);
  });

  it('sample.request.fulfill 寄出前拦截客户停用、往来冻结与已关闭/取消审批中关联订单', () => {
    const f = domainFixture();
    const id = f.run({
      type: 'sample.request.save',
      payload: {
        customerId: 'c1',
        orderId: 'ord-open',
        description: '大货产前样',
        quantity: 2,
        unit: '份',
        recipient: 'Anna',
        address: 'Stockholm',
        neededBy: '2026-11-20',
      },
    }).id as string;

    // 1. 客户停用（关系档案归档）
    const rel = f.state.market.relations.find(r => r.id === 'rel-c1')!;
    rel.status = 'archived';
    const snapArchived = structuredClone(f.state);
    expect(() =>
      f.run({ type: 'sample.request.fulfill', payload: { id, sampleId: f.sampleId, quantity: 2, complete: true } }),
    ).toThrow('客户已停用，不能寄出索样');
    expect(f.state).toEqual(snapArchived);
    rel.status = 'active';

    // 2. 客户往来冻结
    rel.hold = { reason: '逾期未结风险冻结', at: f.ctx.now, actor: '财务' };
    const snapHeld = structuredClone(f.state);
    expect(() =>
      f.run({ type: 'sample.request.fulfill', payload: { id, sampleId: f.sampleId, quantity: 2, complete: true } }),
    ).toThrow(/往来已冻结.*逾期未结风险冻结/);
    expect(f.state).toEqual(snapHeld);
    rel.hold = null;

    // 3. 关联订单已取消 / 已作废 / 取消审批中
    const order = f.state.orders.find(o => o.id === 'ord-open')!;
    for (const [patch, pattern] of [
      [{ status: 'cancelled', cancellation: undefined }, /已取消/],
      [{ status: 'void', cancellation: undefined }, /已作废/],
      [{ status: 'approved', cancellation: { status: 'pending' } }, /取消审批中/],
    ] as const) {
      Object.assign(order.governance!, patch);
      const snapOrder = structuredClone(f.state);
      expect(() =>
        f.run({ type: 'sample.request.fulfill', payload: { id, sampleId: f.sampleId, quantity: 2, complete: true } }),
      ).toThrow(pattern);
      expect(f.state).toEqual(snapOrder);
    }

    // 恢复正常状态后允许寄出
    Object.assign(order.governance!, { status: 'approved', cancellation: undefined });
    f.run({ type: 'sample.request.fulfill', payload: { id, sampleId: f.sampleId, quantity: 2, complete: true } });
    expect(readSampleRequests(f.state).find(r => r.id === id)!.state).toBe('sent');
    expect(f.state.fulfillment.samples.find(s => s.id === f.sampleId)!.available).toBe(8);
  });

  it('scopedTargetViolation 覆盖编辑 sample.request.save、sample.request.cancel、sample.request.fulfill 与 sample.request.invoice', () => {
    const f = domainFixture();
    const mineId = f.run({
      type: 'sample.request.save',
      payload: {
        customerId: 'c1',
        description: '本人索样',
        quantity: 1,
        unit: '份',
        recipient: 'Anna',
        address: 'Stockholm',
        neededBy: '2026-11-20',
      },
    }).id as string;
    f.state.customers.push({ ...f.state.customers[0], id: 'c2', code: 'C02', name: 'Other Buyer', owner: '其他人', ownerId: 'other' });
    const otherId = f.run(
      {
        type: 'sample.request.save',
        payload: {
          customerId: 'c2',
          description: '他人索样',
          quantity: 1,
          unit: '份',
          recipient: 'Bob',
          address: 'London',
          neededBy: '2026-11-20',
        },
      },
      { actorId: 'other', actorName: '其他人' },
    ).id as string;

    const scope: MistDataScope = { actorId: 'sales', userIds: ['sales'], teamIds: [] };
    // 新建不拦截
    expect(scopedTargetViolation(f.state, scope, { type: 'sample.request.save', payload: { customerId: 'c1' } })).toBeNull();
    // 本人范围内全部放行
    expect(scopedTargetViolation(f.state, scope, { type: 'sample.request.save', payload: { id: mineId } })).toBeNull();
    expect(scopedTargetViolation(f.state, scope, { type: 'sample.request.cancel', payload: { id: mineId } })).toBeNull();
    expect(scopedTargetViolation(f.state, scope, { type: 'sample.request.fulfill', payload: { id: mineId } })).toBeNull();
    expect(scopedTargetViolation(f.state, scope, { type: 'sample.request.invoice', payload: { id: mineId } })).toBeNull();
    // 范围外全部前置拦截
    expect(scopedTargetViolation(f.state, scope, { type: 'sample.request.save', payload: { id: otherId } })).toEqual({ path: 'sampleRequests', id: otherId });
    expect(scopedTargetViolation(f.state, scope, { type: 'sample.request.cancel', payload: { id: otherId } })).toEqual({ path: 'sampleRequests', id: otherId });
    expect(scopedTargetViolation(f.state, scope, { type: 'sample.request.fulfill', payload: { id: otherId } })).toEqual({ path: 'sampleRequests', id: otherId });
    expect(scopedTargetViolation(f.state, scope, { type: 'sample.request.invoice', payload: { id: otherId } })).toEqual({ path: 'sampleRequests', id: otherId });
  });

  it('财务驳回样品费发票后自动重开或补建 sample-request-fee 待办且多次驳回不重复堆积', () => {
    const f = domainFixture();
    const id = f.run({
      type: 'sample.request.save',
      payload: {
        customerId: 'c1',
        description: '收费打样寄送',
        quantity: 2,
        unit: '份',
        recipient: 'Anna',
        address: 'Stockholm',
        neededBy: '2026-11-20',
        feeAmount: 80,
        feeCurrency: 'USD',
      },
    }).id as string;
    f.run({ type: 'sample.request.fulfill', payload: { id, sampleId: f.sampleId, quantity: 2, complete: true } }, { actorId: 'room', actorName: '样品员-李' });

    const feeTasks = () => f.state.tasks.filter(t => t.kind === `sample-request-fee:${id}`);
    expect(feeTasks()).toHaveLength(1);
    expect(feeTasks()[0]).toMatchObject({ done: false, assigneeIds: ['sales'] });

    // 第 1 次开票 -> 待办自动完成
    const inv1 = f.run({ type: 'sample.request.invoice', payload: { id, number: 'SF-W39-1', due: '2026-12-01', fileIds: ['file-1'] } }).invoiceId as string;
    expect(feeTasks()).toHaveLength(1);
    expect(feeTasks()[0].done).toBe(true);

    // 第 1 次财务驳回 -> 原待办重开（不新建重复条）
    f.run({ type: 'finance.receivable.reject', payload: { invoiceId: inv1, reason: '抬头有误' } }, { actorId: 'fin', actorName: '财务-林' });
    expect(readSampleRequests(f.state).find(r => r.id === id)!.fee!.invoiceId).toBeUndefined();
    expect(feeTasks()).toHaveLength(1);
    expect(feeTasks()[0]).toMatchObject({
      done: false,
      assigneeIds: ['sales'],
      target: { view: 'samples', section: 'requests', id },
    });
    expect(feeTasks()[0].doneAt).toBeUndefined();
    expect(feeTasks()[0].doneBy).toBeUndefined();
    expect(feeTasks()[0].title).toContain('SF-W39-1');

    // 第 2 次重开并再次被驳回 -> 仍然只保留 1 条未完成待办
    const inv2 = f.run({ type: 'sample.request.invoice', payload: { id, number: 'SF-W39-2', due: '2026-12-05', fileIds: ['file-1'] } }).invoiceId as string;
    expect(feeTasks()[0].done).toBe(true);
    f.run({ type: 'finance.receivable.reject', payload: { invoiceId: inv2, reason: '币种需核对' } }, { actorId: 'fin', actorName: '财务-林' });
    expect(feeTasks()).toHaveLength(1);
    expect(feeTasks()[0].done).toBe(false);
    expect(feeTasks()[0].title).toContain('SF-W39-2');

    // 历史缺失待办场景：清空原有待办后开票再驳回 -> 自动补建 1 条待办
    f.state.tasks = f.state.tasks.filter(t => t.kind !== `sample-request-fee:${id}`);
    const inv3 = f.run({ type: 'sample.request.invoice', payload: { id, number: 'SF-W39-3', due: '2026-12-10', fileIds: ['file-1'] } }).invoiceId as string;
    expect(feeTasks()).toHaveLength(0);
    f.run({ type: 'finance.receivable.reject', payload: { invoiceId: inv3, reason: '附件模糊' } }, { actorId: 'fin', actorName: '财务-林' });
    expect(feeTasks()).toHaveLength(1);
    expect(feeTasks()[0]).toMatchObject({
      done: false,
      assigneeIds: ['sales'],
      target: { view: 'samples', section: 'requests', id },
    });
  });
});

describe('W39-1.1 MistRepository 仓储层双权限与范围鉴权集成验证', () => {
  const COMPANY = '39393939-3939-4939-8939-393939393939';
  const contract: MistContract = { createMistState, applyMistCommand, mistCommandPermission };
  let root: string;
  let db: MemoryMistDatabase;
  let auth: ReturnType<typeof testAuthority>;
  let repo: MistRepository;
  let workspaceId: string;
  let sampleId: string;
  let salesRequestId: string;
  let otherRequestId: string;

  const actor = (userId: string, role: string, asAgent = false): any => ({
    userId,
    displayName: userId,
    roles: role === 'owner' ? ['owner'] : [],
    roleIds: role === 'owner' ? [] : [`${role}@${COMPANY}`],
    departmentIds: [],
    companyId: COMPANY,
    authorizationLoaded: true,
    ...(asAgent ? { actorKind: 'agent', agentSessionId: 'session-w39', agentMode: 'operate' } : {}),
  });

  const exec = (who: any, command: any) =>
    repo.execute(who, workspaceId, {
      requestId: randomUUID(),
      expectedRevision: db.workspaces.get(workspaceId)!.revision,
      command,
    });

  beforeEach(async () => {
    root = await mkdtemp(path.join(tmpdir(), 'mist-w39-sr-acl-'));
    db = new MemoryMistDatabase();
    auth = testAuthority();
    const salesNoRoomPerms = getDefaultScopeListForRole(SYSTEM_ROLE_IDS.SALES).filter(s => s !== 'sample:room:write');
    const roomOnlyPerms = ['products:read', 'sample:room:write', 'ai:write:medium'];
    const salesWithRoomPerms = [...new Set([...getDefaultScopeListForRole(SYSTEM_ROLE_IDS.SALES), 'ai:write:medium'])];

    auth.users.set('boss', { active: true, permissions: getDefaultScopeListForRole(SYSTEM_ROLE_IDS.SUPER_ADMIN) });
    auth.users.set('sales-noroom', { active: true, permissions: [...salesNoRoomPerms, 'ai:write:medium'] });
    auth.users.set('room-noprod', { active: true, permissions: roomOnlyPerms });
    auth.users.set('sales-room', { active: true, permissions: salesWithRoomPerms });
    auth.users.set('other-sales', { active: true, permissions: salesWithRoomPerms });

    for (const userId of ['boss', 'sales-noroom', 'room-noprod', 'sales-room', 'other-sales']) {
      db.companyMembers.push({ companyId: COMPANY, userId, status: 'active' });
    }

    let n = 0;
    const initCtx: MistContext = {
      id: () => `repo-init-${++n}`,
      now: '2026-11-10T04:00:00Z',
      actorName: 'boss',
      actorId: 'boss',
      members: [
        { id: 'boss', name: 'boss', active: true, groups: ['fabric', 'garment'] },
        { id: 'sales-noroom', name: 'sales-noroom', active: true, groups: ['fabric', 'garment'] },
        { id: 'room-noprod', name: 'room-noprod', active: true, groups: ['fabric', 'garment'] },
        { id: 'sales-room', name: 'sales-room', active: true, groups: ['fabric', 'garment'] },
        { id: 'other-sales', name: 'other-sales', active: true, groups: ['fabric', 'garment'] },
      ],
    } as MistContext;
    let state = createMistState(initCtx, 'empty');
    state.customers.push(
      { id: 'c-noroom', code: 'C1', name: 'Alpha', country: 'US', city: '', industry: '', owner: 'sales-noroom', ownerId: 'sales-noroom', grade: '', currency: 'USD', terms: '', incoterm: '', categories: '', creditLimit: 0, since: '' },
      { id: 'c-room', code: 'C2', name: 'Beta', country: 'US', city: '', industry: '', owner: 'sales-room', ownerId: 'sales-room', grade: '', currency: 'USD', terms: '', incoterm: '', categories: '', creditLimit: 0, since: '' },
      { id: 'c-other', code: 'C3', name: 'Gamma', country: 'US', city: '', industry: '', owner: 'other-sales', ownerId: 'other-sales', grade: '', currency: 'USD', terms: '', incoterm: '', categories: '', creditLimit: 0, since: '' },
    );
    const createdSample = applyMistCommand(
      state,
      {
        type: 'fulfillment.samples.create',
        payload: { name: '现货米样', category: '面料', form: '剪样', quantity: 10, unit: '份', location: 'A1', size: '', color: '黑', source: { kind: 'manual', description: '样品间' }, fileIds: [], note: '' },
      } as MistCommand,
      { ...initCtx, actorId: 'sales-room', actorName: 'sales-room' },
    );
    state = createdSample.state;
    sampleId = String(createdSample.result.id);

    const req1 = applyMistCommand(
      state,
      {
        type: 'sample.request.save',
        payload: { customerId: 'c-noroom', description: 'Alpha 剪样', quantity: 2, unit: '份', recipient: 'Tom', address: 'NY', neededBy: '2026-11-20' },
      } as MistCommand,
      { ...initCtx, actorId: 'sales-noroom', actorName: 'sales-noroom' },
    );
    state = req1.state;
    salesRequestId = String(req1.result.id);

    const req2 = applyMistCommand(
      state,
      {
        type: 'sample.request.save',
        payload: { customerId: 'c-other', description: 'Gamma 剪样', quantity: 2, unit: '份', recipient: 'Bob', address: 'LA', neededBy: '2026-11-20' },
      } as MistCommand,
      { ...initCtx, actorId: 'other-sales', actorName: 'other-sales' },
    );
    state = req2.state;
    otherRequestId = String(req2.result.id);
    // 故意把他人索样单标为已寄出，以验证越权编辑/取消返回 404 而非泄露 422 业务状态
    state.sampleRequests!.find(r => r.id === otherRequestId)!.state = 'sent';

    workspaceId = randomUUID();
    db.workspaces.set(workspaceId, {
      id: workspaceId,
      ownerId: 'boss',
      companyId: COMPANY,
      slug: `company@${COMPANY}`,
      name: '测试公司',
      revision: 0,
      state,
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    repo = new MistRepository(db, contract, new MistPrivateFiles(root), auth.authorize, () => new Date('2026-11-10T04:00:00Z'));
  });

  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  it('无 sample:room:write 的业务员直调或经 agent.proposal.create 均被 403 拒绝，撤权后确认提议同样 403', async () => {
    const revBefore = db.workspaces.get(workspaceId)!.revision;
    const fulfillCmd = {
      type: 'sample.request.fulfill',
      payload: { id: salesRequestId, sampleId, quantity: 2, complete: true },
    };

    // 1. 缺 sample:room:write 直调被 403 拒绝
    await expect(exec(actor('sales-noroom', SYSTEM_ROLE_IDS.SALES), fulfillCmd)).rejects.toMatchObject({ status: 403 });
    // 2. 缺 sample:room:write 试图经 agent.proposal.create 绕过同样 403
    await expect(
      exec(actor('sales-noroom', SYSTEM_ROLE_IDS.SALES, true), {
        type: 'agent.proposal.create',
        payload: { summary: ['越权寄样：Alpha 剪样'], command: fulfillCmd },
      }),
    ).rejects.toMatchObject({ status: 403 });

    // 3. 只有 sample:room:write 但缺 products:write 同样 403
    await expect(exec(actor('room-noprod', SYSTEM_ROLE_IDS.SALES), fulfillCmd)).rejects.toMatchObject({ status: 403 });
    await expect(
      exec(actor('room-noprod', SYSTEM_ROLE_IDS.SALES, true), {
        type: 'agent.proposal.create',
        payload: { summary: ['缺开发权限寄样：Alpha 剪样'], command: fulfillCmd },
      }),
    ).rejects.toMatchObject({ status: 403 });

    expect(db.workspaces.get(workspaceId)!.revision).toBe(revBefore);
    expect(db.workspaces.get(workspaceId)!.state.fulfillment.samples.find((s: any) => s.id === sampleId).available).toBe(10);

    // 4. 持双权限的 sales-room 为本人申请创建提议 -> 撤回 sample:room:write 后确认提议必须 403
    const ownReq = await exec(actor('sales-room', SYSTEM_ROLE_IDS.SALES), {
      type: 'sample.request.save',
      payload: { customerId: 'c-room', description: 'Beta 剪样', quantity: 2, unit: '份', recipient: 'Eve', address: 'SF', neededBy: '2026-11-20' },
    });
    const ownReqId = ownReq.receipt.result.id as string;
    const ownFulfill = { type: 'sample.request.fulfill', payload: { id: ownReqId, sampleId, quantity: 2, complete: true } };
    const proposed = await exec(actor('sales-room', SYSTEM_ROLE_IDS.SALES, true), {
      type: 'agent.proposal.create',
      payload: { summary: ['合法创建寄样提议：Beta 剪样'], command: ownFulfill },
    });
    const proposalId = proposed.receipt.result.id as string;

    // 撤回样品间权限后确认提议必须被 403 拦截
    auth.users.get('sales-room')!.permissions = auth.users.get('sales-room')!.permissions.filter(p => p !== 'sample:room:write');
    await expect(
      exec(actor('sales-room', SYSTEM_ROLE_IDS.SALES), {
        type: 'agent.proposal.confirm',
        payload: { id: proposalId },
      }),
    ).rejects.toMatchObject({ status: 403 });

    // 恢复双权限后直调成功扣减库存
    auth.users.get('sales-room')!.permissions.push('sample:room:write');
    const fulfilled = await exec(actor('sales-room', SYSTEM_ROLE_IDS.SALES), ownFulfill);
    expect(fulfilled.workspace.state.sampleRequests!.find(r => r.id === ownReqId)!.state).toBe('sent');
    expect(fulfilled.workspace.state.fulfillment.samples.find(s => s.id === sampleId)!.available).toBe(8);
  });

  it('W98-Fix-SampleRoomAcl：仅持 products:write 无 sample:room:write 直调/预演/提议 fulfillment.samples.move（全 kind）与 delete 均 403，开发案直寄仍按开发权限放行', async () => {
    // 1. 扩展权限清单只覆盖 move / delete，元数据操作保持 products:write
    expect(fulfillmentCommandExtraPermissions({ type: 'fulfillment.samples.move' })).toEqual([SAMPLE_ROOM_WRITE_SCOPE]);
    expect(fulfillmentCommandExtraPermissions({ type: 'fulfillment.samples.delete' })).toEqual([SAMPLE_ROOM_WRITE_SCOPE]);
    for (const metaType of ['fulfillment.samples.create', 'fulfillment.samples.sync', 'fulfillment.samples.shippingBasis', 'fulfillment.samples.edit']) {
      expect(fulfillmentCommandExtraPermissions({ type: metaType })).toEqual([]);
    }

    // 2. 域层 ctx.can 双权强校验（仅 products:write 或仅 sample:room:write 均抛 FORBIDDEN 403）
    const df = domainFixture();
    const beforeDomain = structuredClone(df.state);
    const movePayloads = [
      { id: df.sampleId, kind: 'lend', quantity: 1, person: 'Tom', location: '', note: '' },
      { id: df.sampleId, kind: 'return', loanId: 'missing', quantity: 1, person: 'Tom', location: 'A1', note: '' },
      { id: df.sampleId, kind: 'send', sendPurpose: 'other', quantity: 1, person: 'Tom', location: '', note: '测试' },
      { id: df.sampleId, kind: 'move', quantity: 0, person: '', location: 'B1', note: '' },
      { id: df.sampleId, kind: 'scrap', quantity: 1, person: '', location: '', note: '损坏' },
      { id: df.sampleId, kind: 'returnFactory', quantity: 1, person: '工厂', location: '', note: '退回' },
    ];
    for (const payload of movePayloads) {
      expect(() => df.run({ type: 'fulfillment.samples.move', payload }, { can: undefined })).toThrow(/样品间办理权限/);
      expect(() => df.run({ type: 'fulfillment.samples.move', payload }, { can: (s: string) => s === 'products:write' })).toThrow(/样品间办理权限/);
      expect(() => df.run({ type: 'fulfillment.samples.move', payload }, { can: (s: string) => s === 'sample:room:write' })).toThrow(/样品间办理权限/);
    }
    expect(() => df.run({ type: 'fulfillment.samples.delete', payload: { id: df.sampleId, reason: '缺can' } }, { can: undefined })).toThrow(/样品间办理权限/);
    expect(() => df.run({ type: 'fulfillment.samples.delete', payload: { id: df.sampleId, reason: '越权' } }, { can: (s: string) => s === 'products:write' })).toThrow(/样品间办理权限/);
    expect(() => df.run({ type: 'fulfillment.samples.delete', payload: { id: df.sampleId, reason: '越权' } }, { can: (s: string) => s === 'sample:room:write' })).toThrow(/样品间办理权限/);
    expect(df.state).toEqual(beforeDomain);

    // 3. 仓储层：无 sample:room:write 的 sales-noroom 对全部 move kind 和 delete 均 403（含 preview、agent.proposal.create 与撤权后 confirm）
    const noroom = actor('sales-noroom', SYSTEM_ROLE_IDS.SALES);
    const revBefore = db.workspaces.get(workspaceId)!.revision;
    const sampleBefore = structuredClone(db.workspaces.get(workspaceId)!.state.fulfillment.samples.find((s: any) => s.id === sampleId));
    const roomCreate = await exec(actor('sales-room', SYSTEM_ROLE_IDS.SALES), {
      type: 'fulfillment.samples.create',
      payload: { name: '仅元数据可建', category: '面料', form: '剪样', quantity: 5, unit: '份', location: 'A2', size: '', color: '白', source: { kind: 'manual', description: '样品间' }, fileIds: [], note: '' },
    });
    const createdId = String(roomCreate.receipt.result.id);
    // sales-noroom 仍可做元数据操作 create / edit / sync
    const metaCreate = await exec(noroom, {
      type: 'fulfillment.samples.create',
      payload: { name: '业务员建样', category: '面料', form: '色卡', quantity: 3, unit: '份', location: 'A3', size: '', color: '蓝', source: { kind: 'manual', description: '客户来样' }, fileIds: [], note: '' },
    });
    const ownSampleId = String(metaCreate.receipt.result.id);
    await exec(noroom, { type: 'fulfillment.samples.edit', payload: { id: ownSampleId, location: 'A3', note: '更新备注', fileIds: [] } });
    await exec(noroom, { type: 'fulfillment.samples.sync', payload: {} });

    const blockedCommands: MistCommand[] = [
      ...['lend', 'return', 'send', 'move', 'scrap', 'returnFactory'].map(kind => ({
        type: 'fulfillment.samples.move',
        payload: { id: ownSampleId, kind, quantity: kind === 'move' ? 0 : 1, person: 'Tom', location: 'B2', note: '越权测试', ...(kind === 'send' ? { sendPurpose: 'other' } : {}), ...(kind === 'return' ? { loanId: 'loan-x' } : {}) },
      } as unknown as MistCommand)),
      { type: 'fulfillment.samples.delete', payload: { id: ownSampleId, reason: '越权删除' } },
    ];
    const snapBeforeBlocked = structuredClone(db.workspaces.get(workspaceId)!.state.fulfillment.samples);
    const roomOnly = actor('room-noprod', SYSTEM_ROLE_IDS.SALES);
    for (const cmd of blockedCommands) {
      await expect(exec(noroom, cmd)).rejects.toMatchObject({ status: 403 });
      await expect(exec(roomOnly, cmd)).rejects.toMatchObject({ status: 403 });
      await expect(repo.preview(noroom, workspaceId, { requestId: randomUUID(), expectedRevision: db.workspaces.get(workspaceId)!.revision, command: cmd })).rejects.toMatchObject({ status: 403 });
      await expect(exec(actor('sales-noroom', SYSTEM_ROLE_IDS.SALES, true), {
        type: 'agent.proposal.create',
        payload: { summary: ['越权样品间操作'], command: cmd },
      })).rejects.toMatchObject({ status: 403 });
    }
    expect(db.workspaces.get(workspaceId)!.state.fulfillment.samples).toEqual(snapBeforeBlocked);
    expect(revBefore).toBeLessThanOrEqual(db.workspaces.get(workspaceId)!.revision);
    expect(sampleBefore).toBeDefined();

    // 4. 持双权创建 move / delete 提议 -> 撤回 sample:room:write 后确认提议均 403；恢复后 move 成功
    const validMove: MistCommand = { type: 'fulfillment.samples.move', payload: { id: createdId, kind: 'move', quantity: 0, person: '', location: 'C1', note: '移位' } };
    const validDelete: MistCommand = { type: 'fulfillment.samples.delete', payload: { id: createdId, reason: '清理' } };
    const moveProposal = await exec(actor('sales-room', SYSTEM_ROLE_IDS.SALES, true), {
      type: 'agent.proposal.create',
      payload: { summary: ['样品移位 C1'], command: validMove },
    });
    const deleteProposal = await exec(actor('sales-room', SYSTEM_ROLE_IDS.SALES, true), {
      type: 'agent.proposal.create',
      payload: { summary: ['删除样品'], command: validDelete },
    });
    auth.users.get('sales-room')!.permissions = auth.users.get('sales-room')!.permissions.filter(p => p !== 'sample:room:write');
    await expect(exec(actor('sales-room', SYSTEM_ROLE_IDS.SALES), {
      type: 'agent.proposal.confirm',
      payload: { id: String(moveProposal.receipt.result.id) },
    })).rejects.toMatchObject({ status: 403 });
    await expect(exec(actor('sales-room', SYSTEM_ROLE_IDS.SALES), {
      type: 'agent.proposal.confirm',
      payload: { id: String(deleteProposal.receipt.result.id) },
    })).rejects.toMatchObject({ status: 403 });
    auth.users.get('sales-room')!.permissions.push('sample:room:write');
    await exec(actor('sales-room', SYSTEM_ROLE_IDS.SALES), {
      type: 'agent.proposal.confirm',
      payload: { id: String(moveProposal.receipt.result.id) },
    });
    expect(db.workspaces.get(workspaceId)!.state.fulfillment.samples.find((s: any) => s.id === createdId)!.location).toBe('C1');

    // 5. 验证仅持 products:write 的业务员从开发案直接发样 development.sample.dispatch 仍放行（走开发案业务权限）
    db.workspaces.get(workspaceId)!.state = withTestFactories(db.workspaces.get(workspaceId)!.state);
    const devRes = await exec(noroom, {
      type: 'development.submit',
      payload: {
        values: {
          domain: 'fabric', name: '直寄面料', customer: 'c-noroom', style: 'DV-01', season: 'SS27', category: '梭织',
          kind: 'new', requestType: 'replicate', fabric: '棉', color: '白', target: '', sizeBase: '', goal: '客户确认',
          factories: ['测试面料厂'], due: '2026-11-20', collaborators: [], sampleQuantity: 2, sampleForm: '米样', sampleUnit: '米',
          targetUnit: '米', targetCurrency: 'CNY',
        },
        fileIds: [],
      },
    } as any);
    const devId = String(devRes.receipt.result.devId);
    const verId = String(devRes.receipt.result.versionId);
    await exec(noroom, {
      type: 'development.recordSample',
      payload: { devId, versionId: verId, sample: 'SMP-DV1', quantity: 2, form: '米样', unit: '米', location: 'A1', color: '白', size: '', returnedAt: '2026-11-10T04:00:00Z' },
    } as any);
    const devSample = db.workspaces.get(workspaceId)!.state.fulfillment.samples.find((s: any) => s.source.kind === 'version' && s.source.versionId === verId)!;
    // 传入非本版样品 ID（如手工样）必须被 422 拒绝，不能借开发案直寄动用其他样品间实物
    await expect(exec(noroom, {
      type: 'development.sample.dispatch',
      payload: { devId, versionId: verId, purpose: 'other', sampleId: ownSampleId, quantity: 1, recipient: 'Tom', note: '越界引用手工样' },
    } as any)).rejects.toMatchObject({ status: 422 });
    const dispatched = await exec(noroom, {
      type: 'development.sample.dispatch',
      payload: { devId, versionId: verId, purpose: 'other', sampleId: devSample.id, quantity: 1, recipient: 'Tom', note: '开发案直寄' },
    } as any);
    expect(dispatched.receipt.result.id).toBeTruthy();
    expect(db.workspaces.get(workspaceId)!.state.fulfillment.samples.find((s: any) => s.id === devSample.id)!.available).toBe(1);
  });

  it('受限业务员编辑/取消/寄出范围外他人索样单前置返回 404 而非泄露 422 业务状态', async () => {
    const revBefore = db.workspaces.get(workspaceId)!.revision;
    const who = actor('sales-room', SYSTEM_ROLE_IDS.SALES);
    await expect(
      exec(who, {
        type: 'sample.request.save',
        payload: { id: otherRequestId, customerId: 'c-room', description: '尝试篡改', quantity: 1, unit: '份', recipient: 'X', address: 'Y', neededBy: '2026-11-20' },
      }),
    ).rejects.toMatchObject({ status: 404 });
    await expect(
      exec(who, { type: 'sample.request.cancel', payload: { id: otherRequestId, reason: '越权取消' } }),
    ).rejects.toMatchObject({ status: 404 });
    await expect(
      exec(who, { type: 'sample.request.fulfill', payload: { id: otherRequestId, sampleId, quantity: 1, complete: true } }),
    ).rejects.toMatchObject({ status: 404 });
    expect(db.workspaces.get(workspaceId)!.revision).toBe(revBefore);
  });
});

describe('W39-1.2 归档档案/终态附件与来源冻结、面料正数规格与活动启动复核', () => {
  const baseFabricInput = (over: Record<string, unknown> = {}) => ({
    sku: 'FAB-W39-01',
    name: '精纺美利奴羊毛',
    category: 'fabric',
    season: 'AW26',
    supplierId: '',
    supplierCode: '',
    composition: '100% Wool',
    specification: '',
    color: 'Navy',
    unit: '米',
    cost: '',
    currency: 'USD',
    sourceDevId: '',
    sourceVersionId: '',
    fileIds: [],
    note: '',
    ...over,
  });

  it('productSpecs 拒绝面料 0 / 0.00 克重与门幅，放行正数与空值', () => {
    const f = domainFixture();
    for (const bad of ['0', '0.0', '0.00', '00.00', '-10', 'abc']) {
      expect(() =>
        f.run({ type: 'market.product.save', payload: { input: baseFabricInput({ sku: `FAB-W-${bad}`, specs: { weight: bad } }) } }),
      ).toThrow('克重须为大于零的数字（g/m²）');
      expect(() =>
        f.run({ type: 'market.product.save', payload: { input: baseFabricInput({ sku: `FAB-D-${bad}`, specs: { width: bad } }) } }),
      ).toThrow('门幅须为大于零的数字（cm）');
    }

    // 正数与留空均允许
    const p1 = f.run({
      type: 'market.product.save',
      payload: { input: baseFabricInput({ sku: 'FAB-OK-1', specs: { weight: '0.01', width: '150.5' } }) },
    }).id as string;
    expect(f.state.market.products.find(p => p.id === p1)!.specs).toEqual({ weight: '0.01', width: '150.5' });

    const p2 = f.run({
      type: 'market.product.save',
      payload: { input: baseFabricInput({ sku: 'FAB-OK-2', specs: { weight: '', width: '' } }) },
    }).id as string;
    expect(f.state.market.products.find(p => p.id === p2)!.specs).toBeUndefined();
  });

  it('market.product.source.remove 拦截已归档产品，恢复后放行', () => {
    const f = domainFixture();
    const supplierId = f.run({
      type: 'market.supplier.save',
      payload: { input: { name: '江南精纺厂', type: '织造', country: 'CN', address: '苏州', capabilities: '精纺', capacity: 1000, capacityUnit: '米', leadDays: 15 } },
    }).id as string;
    const productId = f.run({ type: 'market.product.save', payload: { input: baseFabricInput() } }).id as string;
    const sourceCan = { can: (scope: string) => scope === 'products:write' || scope === 'suppliers:read' || scope === 'procurement:write' };
    f.run({
      type: 'market.product.source.save',
      payload: { productId, supplierId, price: '11.80', currency: 'USD', moq: '300', leadDays: 14, note: '首报' },
    }, sourceCan);
    f.run({ type: 'market.product.status', payload: { id: productId, status: 'archived' } });

    const snap = structuredClone(f.state);
    expect(() =>
      f.run({ type: 'market.product.source.remove', payload: { productId, supplierId, reason: '试图篡改归档档案' } }, sourceCan),
    ).toThrow('归档产品须先恢复再编辑');
    expect(f.state).toEqual(snap);

    f.run({ type: 'market.product.status', payload: { id: productId, status: 'active' } });
    f.run({ type: 'market.product.source.remove', payload: { productId, supplierId, reason: '停产调整' } }, sourceCan);
    expect(f.state.market.products.find(p => p.id === productId)!.sources).toEqual([]);
  });

  it('market.attachment.set 拦截归档 product/relation、已准备或归档 lookbook、已转化 lead/showLead 及终态 campaign', () => {
    const f = domainFixture();
    const productId = f.run({ type: 'market.product.save', payload: { input: baseFabricInput() } }).id as string;
    const seasonId = f.run({
      type: 'market.season.save',
      payload: { input: { code: 'AW26', name: '26秋冬', startDate: '2026-08-01', endDate: '2026-12-31', status: 'Active', milestones: [] } },
    }).id as string;
    const showId = f.run({
      type: 'market.show.save',
      payload: { input: { name: '上海面料展', location: '上海', seasonId, startDate: '2026-10-01', endDate: '2026-10-03', booth: 'E1', attendees: '王', cost: '0', currency: 'USD', status: 'Ongoing' } },
    }).id as string;
    const campCompleted = f.run({
      type: 'market.campaign.save',
      payload: { input: { name: '秋冬推广A', type: '产品画册', seasonId, showId: '', startDate: '2026-10-01', endDate: '2026-11-30', target: '欧洲', budget: '100', actualCost: '80', currency: 'USD', owner: '王', productIds: [productId] } },
    }).id as string;
    const campCancelled = f.run({
      type: 'market.campaign.save',
      payload: { input: { name: '秋冬推广B', type: '产品画册', seasonId, showId: '', startDate: '2026-10-01', endDate: '2026-11-30', target: '欧洲', budget: '100', actualCost: '0', currency: 'USD', owner: '王', productIds: [productId] } },
    }).id as string;
    const campLeadId = f.run({
      type: 'market.lead.save',
      payload: { input: { name: 'Lars', company: 'Nordic Wear AB', email: '', phone: '', demand: '羊毛呢', source: 'campaign', parentId: campCompleted, customerId: 'c1', followUpDate: '2026-11-15', estimatedValue: '1000', actualValue: '0', currency: 'USD' } },
    }).id as string;
    const showLeadId = f.run({
      type: 'market.showLead.save',
      payload: { input: { name: 'Eva', company: 'Nordic Wear AB', email: '', phone: '', demand: '羊绒呢', source: 'show', parentId: showId, customerId: 'c1', followUpDate: '2026-11-15', estimatedValue: '2000', actualValue: '0', currency: 'USD' } },
    }).id as string;
    const lookbookId = f.run({
      type: 'market.lookbook.save',
      payload: { input: { name: 'AW26 画册', customerId: 'c1', productIds: [productId] } },
    }).id as string;
    const partnerRelId = f.run({
      type: 'market.relation.save',
      payload: { input: { name: '历史合作方', category: 'Partner', customerId: '', supplierId: '', country: 'CN', address: '', aliases: [] } },
    }).id as string;

    // 活跃/草稿态允许修改附件
    f.run({ type: 'market.attachment.set', payload: { kind: 'product', id: productId, fileIds: ['file-1'] } });
    f.run({ type: 'market.attachment.set', payload: { kind: 'relation', id: partnerRelId, fileIds: ['file-1'] } });
    f.run({ type: 'market.attachment.set', payload: { kind: 'lookbook', id: lookbookId, fileIds: ['file-1'] } });
    f.run({ type: 'market.attachment.set', payload: { kind: 'lead', id: campLeadId, fileIds: ['file-1'] } });
    f.run({ type: 'market.attachment.set', payload: { kind: 'showLead', id: showLeadId, fileIds: ['file-1'] } });
    f.run({ type: 'market.attachment.set', payload: { kind: 'campaign', id: campCompleted, fileIds: ['file-1'] } });

    // 推进至归档/终态
    f.run({ type: 'market.lookbook.status', payload: { id: lookbookId, status: 'Prepared' } });
    expect(() =>
      f.run({ type: 'market.attachment.set', payload: { kind: 'lookbook', id: lookbookId, fileIds: ['file-2'] } }),
    ).toThrow('已准备或归档画册的附件已冻结');
    f.run({ type: 'market.lookbook.status', payload: { id: lookbookId, status: 'Archived' } });
    expect(() =>
      f.run({ type: 'market.attachment.set', payload: { kind: 'lookbook', id: lookbookId, fileIds: ['file-2'] } }),
    ).toThrow('已准备或归档画册的附件已冻结');

    f.run({ type: 'market.campaign.status', payload: { id: campCompleted, status: 'Active' } });
    f.run({ type: 'market.campaign.status', payload: { id: campCompleted, status: 'Completed' } });
    f.run({ type: 'market.campaign.status', payload: { id: campCancelled, status: 'Cancelled' } });
    f.run({ type: 'market.lead.convertToCrm', payload: { id: campLeadId, customerId: 'c1' } });
    f.run({ type: 'market.lead.convertToCrm', payload: { id: showLeadId, customerId: 'c1' } });
    f.run({ type: 'market.product.status', payload: { id: productId, status: 'archived' } });
    f.run({ type: 'market.relation.status', payload: { id: partnerRelId, status: 'archived' } });

    const frozenSnap = structuredClone(f.state);
    expect(() =>
      f.run({ type: 'market.attachment.set', payload: { kind: 'product', id: productId, fileIds: ['file-2'] } }),
    ).toThrow('归档产品须先恢复再编辑');
    expect(() =>
      f.run({ type: 'market.attachment.set', payload: { kind: 'relation', id: partnerRelId, fileIds: ['file-2'] } }),
    ).toThrow('已归档关系档案的附件已冻结');
    expect(() =>
      f.run({ type: 'market.attachment.set', payload: { kind: 'lead', id: campLeadId, fileIds: ['file-2'] } }),
    ).toThrow('已转化线索的附件已冻结');
    expect(() =>
      f.run({ type: 'market.attachment.set', payload: { kind: 'showLead', id: showLeadId, fileIds: ['file-2'] } }),
    ).toThrow('已转化线索的附件已冻结');
    expect(() =>
      f.run({ type: 'market.attachment.set', payload: { kind: 'campaign', id: campCompleted, fileIds: ['file-2'] } }),
    ).toThrow('已完成或已取消活动的附件已冻结');
    expect(() =>
      f.run({ type: 'market.attachment.set', payload: { kind: 'campaign', id: campCancelled, fileIds: ['file-2'] } }),
    ).toThrow('已完成或已取消活动的附件已冻结');
    expect(f.state).toEqual(frozenSnap);
  });

  it('market.campaign.status 切换为 Active（含草稿启动与暂停恢复）时复核全部关联产品未归档', () => {
    const f = domainFixture();
    const p1 = f.run({ type: 'market.product.save', payload: { input: baseFabricInput({ sku: 'FAB-ACT-1' }) } }).id as string;
    const p2 = f.run({ type: 'market.product.save', payload: { input: baseFabricInput({ sku: 'FAB-ACT-2' }) } }).id as string;
    const draftCamp = f.run({
      type: 'market.campaign.save',
      payload: { input: { name: '草稿活动', type: '产品画册', seasonId: '', showId: '', startDate: '2026-10-01', endDate: '2026-12-31', target: '北欧', budget: '50', actualCost: '0', currency: 'USD', owner: '王', productIds: [p1, p2] } },
    }).id as string;
    const pausedCamp = f.run({
      type: 'market.campaign.save',
      payload: { input: { name: '暂停活动', type: '产品画册', seasonId: '', showId: '', startDate: '2026-10-01', endDate: '2026-12-31', target: '北欧', budget: '50', actualCost: '0', currency: 'USD', owner: '王', productIds: [p2] } },
    }).id as string;
    f.run({ type: 'market.campaign.status', payload: { id: pausedCamp, status: 'Active' } });
    f.run({ type: 'market.campaign.status', payload: { id: pausedCamp, status: 'Paused' } });

    // 归档 p2 后，草稿活动启动与暂停活动恢复均须拦截
    const p3 = f.run({ type: 'market.product.save', payload: { input: baseFabricInput({ sku: 'FAB-ACT-3' }) } }).id as string;
    f.run({ type: 'market.product.status', payload: { id: p2, status: 'archived' } });
    f.run({ type: 'market.product.status', payload: { id: p3, status: 'archived' } });

    // 编辑暂停活动与草稿画册时，允许原样保留既有已关联归档产品修改费用/说明；禁止新建或新换入其他归档产品
    const draftLb = f.run({
      type: 'market.lookbook.save',
      payload: { input: { name: '草稿画册', customerId: 'c1', productIds: [p1] } },
    }).id as string;
    f.run({ type: 'market.product.status', payload: { id: p1, status: 'archived' } });

    f.run({
      type: 'market.campaign.save',
      payload: {
        id: pausedCamp,
        input: { name: '暂停活动', type: '产品画册', seasonId: '', showId: '', startDate: '2026-10-01', endDate: '2026-12-31', target: '北欧', budget: '50', actualCost: '35', currency: 'USD', owner: '王', productIds: [p2], note: '补充实际费用' },
      },
    });
    expect(f.state.market.campaigns.find(c => c.id === pausedCamp)).toMatchObject({ actualCost: '35', note: '补充实际费用', productIds: [p2] });

    f.run({
      type: 'market.lookbook.save',
      payload: { id: draftLb, input: { name: '草稿画册', customerId: 'c1', productIds: [p1], note: '更新画册说明' } },
    });
    expect(f.state.market.lookbooks.find(b => b.id === draftLb)).toMatchObject({ note: '更新画册说明', productIds: [p1] });

    // 严禁在编辑时换入其他未关联归档产品，亦严禁新建活动/画册时直接关联归档产品
    expect(() =>
      f.run({
        type: 'market.campaign.save',
        payload: {
          id: pausedCamp,
          input: { name: '暂停活动', type: '产品画册', seasonId: '', showId: '', startDate: '2026-10-01', endDate: '2026-12-31', target: '北欧', budget: '50', actualCost: '35', currency: 'USD', owner: '王', productIds: [p3] },
        },
      }),
    ).toThrow('已归档产品不可用于新活动');
    expect(() =>
      f.run({
        type: 'market.campaign.save',
        payload: {
          input: { name: '新建活动', type: '产品画册', seasonId: '', showId: '', startDate: '2026-10-01', endDate: '2026-12-31', target: '北欧', budget: '50', actualCost: '0', currency: 'USD', owner: '王', productIds: [p2] },
        },
      }),
    ).toThrow('已归档产品不可用于新活动');
    expect(() =>
      f.run({
        type: 'market.lookbook.save',
        payload: { id: draftLb, input: { name: '草稿画册', customerId: 'c1', productIds: [p3] } },
      }),
    ).toThrow('已归档产品不可用于新活动');
    expect(() =>
      f.run({
        type: 'market.lookbook.save',
        payload: { input: { name: '新建画册', customerId: 'c1', productIds: [p1] } },
      }),
    ).toThrow('已归档产品不可用于新活动');
    expect(() => f.run({ type: 'market.lookbook.status', payload: { id: draftLb, status: 'Prepared' } })).toThrow('已归档产品不可用于新活动');

    const before = structuredClone(f.state);
    expect(() => f.run({ type: 'market.campaign.status', payload: { id: draftCamp, status: 'Active' } })).toThrow('已归档产品不可用于新活动');
    expect(() => f.run({ type: 'market.campaign.status', payload: { id: pausedCamp, status: 'Active' } })).toThrow('已归档产品不可用于新活动');
    expect(f.state).toEqual(before);

    // 恢复 p1/p2 后两者均可正常启动/恢复，画册也可准备
    f.run({ type: 'market.product.status', payload: { id: p1, status: 'active' } });
    f.run({ type: 'market.product.status', payload: { id: p2, status: 'active' } });
    f.run({ type: 'market.campaign.status', payload: { id: draftCamp, status: 'Active' } });
    f.run({ type: 'market.campaign.status', payload: { id: pausedCamp, status: 'Active' } });
    f.run({ type: 'market.lookbook.status', payload: { id: draftLb, status: 'Prepared' } });
    expect(f.state.market.campaigns.find(c => c.id === draftCamp)!.status).toBe('Active');
    expect(f.state.market.campaigns.find(c => c.id === pausedCamp)!.status).toBe('Active');
    expect(f.state.market.lookbooks.find(b => b.id === draftLb)!.status).toBe('Prepared');
  });
});
