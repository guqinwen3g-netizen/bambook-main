import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import * as contract from '../shared/mistWorkspace';
import type { MistCommand } from '../shared/mistWorkspace';
import { MIST_READ_SECTIONS } from './access';
import { MistRepository } from './repository';
import { MistPrivateFiles } from './files';
import { MemoryMistDatabase, testActor, testAuthority } from './__tests__/support';

let directory: string, workspaceId: string, db: MemoryMistDatabase, repo: MistRepository;
let auth: ReturnType<typeof testAuthority>;
const now = '2026-10-14T04:00:00.000Z';
const actor = (id = 'other') => ({ ...testActor(id), roles: [], authorizationLoaded: true as const });
const execute = (command: MistCommand, requestId = command.type, subject = actor()) =>
  repo.execute(subject, workspaceId, { requestId, expectedRevision: db.workspaces.get(workspaceId).revision, command });

beforeEach(async () => {
  directory = await mkdtemp(path.join(tmpdir(), 'mist-member-commands-'));
  db = new MemoryMistDatabase(); auth = testAuthority();
  auth.users.get('owner')!.permissions = [...new Set(MIST_READ_SECTIONS.flatMap(section => section.permissions)), 'vouchers:write', 'invoices:write', 'invoices:reconcile'];
  auth.users.get('other')!.permissions = ['orders:read'];
  repo = new MistRepository(db, contract, new MistPrivateFiles(directory), auth.authorize, () => new Date(now));
  workspaceId = (await repo.create(actor('owner'), { name: '隔离权限回归', seed: 'empty' })).id;
  const state = db.workspaces.get(workspaceId).state;
  state.memberIds = ['other'];
  for (const [prefix, target] of [['visible', { view: 'orders/list', id: 'order' }], ['hidden', { view: 'payables', id: 'bill' }]] as const) {
    state.tasks.push({ id: prefix + '-task', title: prefix, due: '', done: false, kind: 'finance', target });
    state.notifications.push({ id: prefix + '-notice', recipientIds: ['owner','other'], title: prefix, detail: '', at: now, readAt: null, target });
    state.calendar.push({ id: prefix + '-calendar', title: prefix, date: '2026-10-14', time: '10:00', note: '', target });
  }
});
afterEach(async () => { await rm(directory, { recursive: true, force: true }); });

describe('样品借出使用当前公司成员目录', () => {
  async function createSample() {
    auth.users.get('owner')!.permissions.push('products:write', 'sample:room:write');
    db.accounts.set('other', { displayName: '陈沐', status: 'active' });
    const created = await execute({ type: 'fulfillment.samples.create', payload: { name: '羊毛短大衣', category: '成衣', form: '开发样', quantity: 1, unit: '件', location: 'A-01', size: 'M', color: '燕麦色', source: { kind: 'manual', description: '工厂来样' }, fileIds: [], note: '' } }, 'create-loan-sample', actor('owner'));
    return created.receipt.result.id!;
  }
  it('预演不落库，实际借给同事后绑定账号与服务端姓名，再按原借出归还', async () => {
    const id = await createSample();
    const command: MistCommand = { type: 'fulfillment.samples.move', payload: { id, kind: 'lend', quantity: 1, borrowerId: 'other', person: '客户端伪造姓名', location: '样品评审室', expectedReturn: '2026-10-20', note: '' } };
    const input = { requestId: 'lend-to-colleague', expectedRevision: db.workspaces.get(workspaceId).revision, command };
    const before = structuredClone(db.workspaces.get(workspaceId)), receipts = db.receipts.size;
    await repo.preview(actor('owner'), workspaceId, input);
    expect(db.workspaces.get(workspaceId)).toEqual(before);
    expect(db.receipts.size).toBe(receipts);
    const loan = await repo.execute(actor('owner'), workspaceId, input);
    let state = db.workspaces.get(workspaceId).state;
    expect(state.fulfillment.sampleMovements.find((move: any) => move.id === loan.receipt.result.id)).toMatchObject({ borrowerId: 'other', person: '陈沐', actor: 'owner', quantity: 1 });
    expect(state.fulfillment.samples.find((sample: any) => sample.id === id).available).toBe(0);
    await execute({ type: 'fulfillment.samples.move', payload: { id, kind: 'return', quantity: 1, loanId: loan.receipt.result.id!, person: '陈沐', location: 'A-01', note: '' } }, 'return-colleague-loan', actor('owner'));
    state = db.workspaces.get(workspaceId).state;
    expect(state.fulfillment.samples.find((sample: any) => sample.id === id).available).toBe(1);
  });
  it.each(['foreign', 'inactive'])('拒绝 %s 借用人，余额、版本及回执保持不变', async condition => {
    const id = await createSample();
    if (condition === 'inactive') db.accounts.set('other', { displayName: '陈沐', status: 'disabled' });
    const before = structuredClone(db.workspaces.get(workspaceId)), receipts = db.receipts.size;
    await expect(execute({ type: 'fulfillment.samples.move', payload: { id, kind: 'lend', quantity: 1, borrowerId: condition === 'foreign' ? 'foreign-user' : 'other', person: '陈沐', location: '', note: '' } }, 'invalid-borrower', actor('owner'))).rejects.toThrow(condition === 'foreign' ? /本公司/ : /停用/);
    expect(db.workspaces.get(workspaceId)).toEqual(before);
    expect(db.receipts.size).toBe(receipts);
  });
});

describe('个人通知已读与共享事项动作均受当前账号可见来源约束', () => {
  for (const subject of ['other', 'owner']) {
    it.each([
      { type: 'notification.read', payload: { id: 'hidden-notice' } },
      { type: 'task.complete', payload: { id: 'hidden-task', done: true } },
      { type: 'calendar.save', payload: { id: 'hidden-calendar', title: '覆盖隐藏日程', date: '2026-10-14', time: '12:00', note: '' } },
    ] as MistCommand[])(`${subject} 知道隐藏 ID 也不能执行 $type`, async command => {
      auth.users.get(subject)!.permissions = ['orders:read'];
      const before = structuredClone(db.workspaces.get(workspaceId)), receipts = db.receipts.size;
      await expect(execute(command, 'hidden-attempt', actor(subject))).rejects.toMatchObject({ status: 404 });
      expect(db.workspaces.get(workspaceId)).toEqual(before);
      expect(db.receipts.size).toBe(receipts);
    });

    it(`${subject} 全部已读只改变可见通知，并可原样重放`, async () => {
      auth.users.get(subject)!.permissions = ['orders:read'];
      const input = { requestId: 'visible-read-all', expectedRevision: 0, command: { type: 'notification.readAll' as const, payload: {} } };
      const first = await repo.execute(actor(subject), workspaceId, input);
      const state = db.workspaces.get(workspaceId).state;
      expect(state.notifications.find((item: any) => item.id === 'visible-notice').readBy).toEqual({[subject]:now});
      expect(first.workspace.state.notifications.find((item: any) => item.id === 'visible-notice').readAt).toBe(now);
      expect(state.notifications.find((item: any) => item.id === 'hidden-notice').readBy).toBeUndefined();
      const replay = await repo.execute(actor(subject), workspaceId, input);
      expect(replay.replayed).toBe(true);
      expect(replay.workspace.revision).toBe(first.workspace.revision);
      expect(db.workspaces.get(workspaceId).state.notifications).toEqual(state.notifications);
    });
  }

  it('服务端持久化本人已读后，另一收件人的投影仍然未读', async () => {
    await execute({type:'notification.read',payload:{id:'visible-notice'}},'owner-read',actor('owner'));
    const stored=db.workspaces.get(workspaceId).state.notifications.find((item:any)=>item.id==='visible-notice');
    expect(stored.readBy).toEqual({owner:now});
    const otherView=await repo.get(actor('other'),workspaceId);
    expect(otherView.state.notifications.find((item:any)=>item.id==='visible-notice')?.readAt).toBeNull();
    const result=await execute({type:'notification.readAll',payload:{}},'other-empty-batch',actor('other'));
    expect(result.workspace.state.notifications.find((item:any)=>item.id==='visible-notice').readAt).toBe(now);
    expect(db.workspaces.get(workspaceId).state.notifications.find((item:any)=>item.id==='visible-notice').readBy).toEqual({owner:now,other:now});
  });

  it('没有收件人的旧流水即使公司负责人也不能标已读', async () => {
    const state=db.workspaces.get(workspaceId).state;
    delete state.notifications[0].recipientIds;
    await expect(execute({type:'notification.read',payload:{id:'visible-notice'}},'legacy-read',actor('owner'))).rejects.toMatchObject({status:404});
    expect(state.notifications[0].readBy).toBeUndefined();
  });

  it('可见通知、任务、日程仍可办理，隐藏记录保持完整', async () => {
    const hidden = structuredClone(db.workspaces.get(workspaceId).state.calendar[1]);
    // 可见之外还须有办理资格：本事项指派给执行人（未指派且无岗位权限的事项需来源写入权限，见 securityScopeFixes.test.ts）。
    db.workspaces.get(workspaceId).state.tasks.find((item: any) => item.id === 'visible-task').assigneeIds = ['other'];
    await execute({ type: 'notification.read', payload: { id: 'visible-notice' } });
    await execute({ type: 'task.complete', payload: { id: 'visible-task', done: true } });
    await execute({ type: 'calendar.save', payload: { id: 'visible-calendar', title: '可见日程更新', date: '2026-10-14', time: '12:00', note: '', target: { view: 'orders/list', id: 'order' } } });
    const state = db.workspaces.get(workspaceId).state;
    expect(state.tasks.find((item: any) => item.id === 'visible-task').done).toBe(true);
    expect(state.calendar.find((item: any) => item.id === 'visible-calendar').title).toBe('可见日程更新');
    expect(state.calendar.find((item: any) => item.id === 'hidden-calendar')).toEqual(hidden);
    expect(state.notifications.find((item: any) => item.id === 'hidden-notice').readBy).toBeUndefined();
  });

  it('不能借新建或修改可见日程关联无读取权限的来源', async () => {
    const before = structuredClone(db.workspaces.get(workspaceId)), receipts = db.receipts.size;
    for (const id of [undefined, 'visible-calendar']) {
      await expect(execute({ type: 'calendar.save', payload: { id, title: '隐藏财务来源', date: '2026-10-14', time: '12:00', note: '', target: { view: 'payables', id: 'bill' } } }, 'hidden-target-' + id)).rejects.toMatchObject({ status: 403 });
    }
    expect(db.workspaces.get(workspaceId)).toEqual(before);
    expect(db.receipts.size).toBe(receipts);
  });
});

function paymentFixture(reconcile = false) {
  auth.users.get('other')!.permissions = ['invoices:read', 'vouchers:read', 'vouchers:write', ...(reconcile ? ['invoices:reconcile'] : [])];
  const state = db.workspaces.get(workspaceId).state;
  // 付款申请须冻结已核实的收款账户，付款时与供应商现有账户一致。
  const bank = { id: 'bank', currency: 'CNY', accountName: '隔离供应商', bankName: '测试银行', accountNo: '6222000011112222', verification: '电话核实', addedAt: '2026-09-01T00:00:00.000Z', addedBy: '财务', state: 'active' };
  state.market.suppliers.push({ id: 'supplier', name: '隔离供应商', bankAccounts: [bank] });
  state.fulfillment.purchases.push({ id: 'purchase', supplierId: 'supplier', supplier: '隔离供应商', state: 'approved', kind: 'material', currency: 'CNY', amount: 1000, terms: '合同付款条件', lines: [] });
  state.payables.plans.push({ id: 'plan', code: 'PPL-TEST', stage: 'prepayment', purchaseId: 'purchase', purchaseCode: 'PO-TEST', supplierId: 'supplier', supplier: '隔离供应商', currency: 'CNY', amount: 1000, trigger: '合同签订', basis: '合同条款', due: '', note: '', state: 'active', registeredAt: now, registeredBy: 'owner' });
  state.payables.bills.push({ id: 'bill', code: 'AP-TEST', supplierId: 'supplier', supplier: '隔离供应商', invoiceNo: 'VAT-TEST', invoiceDate: '2026-10-13', currency: 'CNY', amount: 1000, taxAmount: 0, taxRate: '', lines: [], terms: [], due: '2026-11-14', dueBasis: '合同付款条件', fileIds: [], note: '', state: 'open', registeredAt: now, registeredBy: 'owner' });
  // 所有付款须先有主管已批准的付款申请：票据付款申请带分配，预付款申请不带。
  const approved = { payee: { accountId: 'bank', accountName: '隔离供应商', bankName: '测试银行', accountNo: '6222000011112222', addedAt: '2026-09-01T00:00:00.000Z' }, reviewerIds: ['manager'], requesterId: 'sales', requester: '业务', submittedAt: '2026-10-12T01:00:00.000Z', reason: '按合同付款', fileIds: [], snapshot: [], state: 'approved', paymentHistory: [], decision: { actorId: 'manager', actor: '主管', at: '2026-10-12T02:00:00.000Z', decision: 'approved', note: '同意' },
    // 分档规则（M4）下已批准申请须带提交时冻结的档位：600 元、该供应商首笔付款 → ≤5 万元级 + 新供应商首笔级，两级由不同人签。
    tier: { cnyAmount: 600, cumulativeCnyAmount: 600, rate: '1', rateSource: '人民币', firstPayment: true, levels: [{ level: 'pay_lt5', reviewerIds: ['manager'] }, { level: 'pay_new_supplier', reviewerIds: ['owner'] }] },
    approvals: [{ level: 'pay_lt5', actorId: 'manager', actor: '主管', at: '2026-10-12T02:00:00.000Z', decision: 'approved', note: '同意' }, { level: 'pay_new_supplier', actorId: 'owner', actor: '总经理', at: '2026-10-12T02:00:00.000Z', decision: 'approved', note: '同意' }] };
  state.payables.requests = [
    { id: 'req-bill', code: 'PR-TEST-1', purpose: 'bill', supplierId: 'supplier', supplier: '隔离供应商', currency: 'CNY', amount: 600, lines: [{ billId: 'bill', billCode: 'AP-TEST', invoiceNo: 'VAT-TEST', amount: 600 }], ...approved },
    { id: 'req-pre', code: 'PR-TEST-2', purpose: 'prepayment', supplierId: 'supplier', supplier: '隔离供应商', currency: 'CNY', amount: 600, planId: 'plan', purchaseId: 'purchase', purchaseCode: 'PO-TEST', lines: [], ...approved },
  ];
}
const payment = (allocations?: Array<{ billId: string; amount: number }>): MistCommand => ({
  type: 'payable.payment.register',
  payload: { requestId: allocations?.length ? 'req-bill' : 'req-pre', date: '2026-10-13', amount: 600, reference: 'BANK-ISOLATED', allocations },
});
describe('供应商付款登记附带分配必须同时具有既有凭证写和核销权限', () => {
  it('只有付款登记权限不能附带分配，拒绝时款项、核销和回执均不改变', async () => {
    paymentFixture();
    const before = structuredClone(db.workspaces.get(workspaceId)), receipts = db.receipts.size;
    await expect(execute(payment([{ billId: 'bill', amount: 600 }]))).rejects.toMatchObject({ status: 403 });
    expect(db.workspaces.get(workspaceId)).toEqual(before);
    expect(db.receipts.size).toBe(receipts);
  });
  it.each([undefined, []])('没有核销权限仍可按已批准预付申请登记付款（不分配），分配参数为 %j', async allocations => {
    paymentFixture();
    await execute(payment(allocations));
    const state = db.workspaces.get(workspaceId).state;
    expect(state.payables.payments).toHaveLength(1);
    expect(state.payables.allocations).toEqual([]);
    expect(state.payments).toHaveLength(1);
  });
  it('同时有两项权限时原子登记和分配，重放不会重复计款，撤权后不能重放', async () => {
    paymentFixture(true);
    const input = { requestId: 'compound-payment', expectedRevision: 0, command: payment([{ billId: 'bill', amount: 600 }]) };
    const first = await repo.execute(actor(), workspaceId, input);
    const replay = await repo.execute(actor(), workspaceId, input);
    expect(replay.replayed).toBe(true);
    expect(replay.workspace.revision).toBe(first.workspace.revision);
    expect(db.workspaces.get(workspaceId).state.payables.allocations).toHaveLength(1);
    auth.users.get('other')!.permissions = ['invoices:read', 'vouchers:read', 'vouchers:write'];
    await expect(repo.execute(actor(), workspaceId, input)).rejects.toMatchObject({ status: 403 });
    expect(db.workspaces.get(workspaceId).state.payments).toHaveLength(1);
  });
  it('冲回付款会连带冲回分配，只有凭证写权限时拒绝且不改变任何记录', async () => {
    paymentFixture(true);
    await execute(payment([{ billId: 'bill', amount: 600 }]), 'pay-before-reverse');
    const paid = db.workspaces.get(workspaceId).state.payables.payments[0].id;
    auth.users.get('other')!.permissions = ['invoices:read', 'vouchers:read', 'vouchers:write'];
    const before = structuredClone(db.workspaces.get(workspaceId));
    await expect(execute({ type: 'payable.payment.reverse', payload: { supplierPaymentId: paid, reason: '流水录错' } } as MistCommand, 'reverse-no-reconcile')).rejects.toMatchObject({ status: 403 });
    expect(db.workspaces.get(workspaceId)).toEqual(before);
  });
  it('当前岗位有核销权限但会话权限上限不允许时仍拒绝复合动作', async () => {
    paymentFixture(true);
    const subject = { ...actor(), permissionCeiling: ['invoices:read', 'vouchers:read', 'vouchers:write'] };
    await expect(execute(payment([{ billId: 'bill', amount: 600 }]), 'ceiling', subject)).rejects.toMatchObject({ status: 403 });
    expect(db.workspaces.get(workspaceId).state.payments).toEqual([]);
  });
  it('事务末尾再次核验核销权限，期间撤权会完整回滚', async () => {
    paymentFixture(true);
    repo = new MistRepository(db, { ...contract, applyMistCommand: (...args) => {
      const applied = contract.applyMistCommand(...args);
      auth.users.get('other')!.permissions = ['invoices:read', 'vouchers:read', 'vouchers:write'];
      return applied;
    } }, new MistPrivateFiles(directory), auth.authorize, () => new Date(now));
    const before = structuredClone(db.workspaces.get(workspaceId)), receipts = db.receipts.size;
    await expect(execute(payment([{ billId: 'bill', amount: 600 }]))).rejects.toMatchObject({ status: 403 });
    expect(db.workspaces.get(workspaceId)).toEqual(before);
    expect(db.receipts.size).toBe(receipts);
  });
});
it.each(['owner','other'])('rejects %s claim approval with business write permission alone before changing any state',async subject=>{
 auth.users.get(subject)!.permissions=['aftersales:write'];
 const before=structuredClone(db.workspaces.get(workspaceId)),receiptCount=db.receipts.size;
 await expect(execute({type:'platform.claim.decide',payload:{id:'pending-disposition',decision:'approved',note:'attempt'}},'claim-approve-denied',actor(subject))).rejects.toMatchObject({status:403,code:'FORBIDDEN'});
 expect(db.workspaces.get(workspaceId)).toEqual(before);expect(db.receipts.size).toBe(receiptCount);
});

it('非管理员的直管审批人可调用 review.escalate 主动提级上报，非直管审批人仍被领域层拒绝', async () => {
  const row = db.workspaces.get(workspaceId);
  // 模拟公司工作区（有 companyId），other 为非管理员的业务部主管（无 users:write），owner 为高层审批人
  row.companyId = 'company-1';
  db.companyMembers.push(
    { companyId: 'company-1', userId: 'owner', status: 'active' },
    { companyId: 'company-1', userId: 'other', status: 'active' },
    { companyId: 'company-1', userId: 'sales-1', status: 'active' },
  );
  auth.users.get('other')!.permissions = ['quotations:read', 'quotations:write', 'quotations:approve'];
  auth.users.get('other')!.companyId = 'company-1';
  auth.users.get('owner')!.permissions = [...auth.users.get('owner')!.permissions, 'quotations:approve'];
  auth.users.get('owner')!.companyId = 'company-1';
  row.state.memberIds = ['owner', 'other', 'sales-1'];
  row.state.market.quotations.push({
    id: 'q-esc', code: 'QT-26-099', customerId: 'c-1', customer: 'Nordic Wool', style: '大衣', currency: 'USD',
    total: 10000, status: 'pending-approval', validUntil: '2026-12-31', lines: [], createdAt: now, updatedAt: now,
    approval: {
      id: 'quotation:q-esc', status: 'pending', submittedAt: now, requesterId: 'sales-1', reviewerId: 'other',
      reviewerIds: ['other', 'owner'], details: [], fileIds: [],
    },
  } as any);
  const reviewId = 'quotation:q-esc';
  // 非直管审批人（owner 是第二层）提级会被领域层拒绝，但不再误报"公司设置只能由公司管理员修改"
  await expect(repo.escalateReview({ ...actor('owner'), companyId: 'company-1' }, workspaceId, reviewId, {
    requestId: 'esc-higher', expectedRevision: row.revision, reason: '越级测试',
  })).rejects.toThrow(/直管审批人/);
  // 非管理员直管审批人（other）可顺利提级上报给高层（owner）
  const reason = '涉及特殊毛利条款，请总经理审批';
  const escalated = await repo.escalateReview({ ...actor('other'), companyId: 'company-1' }, workspaceId, reviewId, {
    requestId: 'esc-supervisor', expectedRevision: row.revision, reason,
  });
  expect(escalated.receipt.result).toMatchObject({ id: reviewId, targetReviewerIds: ['owner'] });
  const stored = db.workspaces.get(workspaceId).state;
  expect(stored.reviewEscalations?.[reviewId]?.escalatedBy).toBe('other');
  expect(stored.reviewEscalations?.[reviewId]?.reason).toBe(reason);
  // events 不携带明文提级原因，原因仅保留在 reviewEscalations 和发给更高层的通知中
  const escEvents = stored.events.filter((e: any) => e.entityType === 'approval' && e.entityId === 'q-esc');
  expect(escEvents.length).toBeGreaterThan(0);
  expect(escEvents[0].text).not.toContain(reason);
  expect(escEvents[0].text).toContain('审批提级上报：');
  const escNotice = stored.notifications.find((n: any) => n.recipientIds?.includes('owner') && n.target?.id === reviewId);
  expect(escNotice?.title).toContain(reason);
});

it('W74-Fix-B: applyMistCommand 的 review.escalate 事件同样不包含明文提级原因，原因仅留存 reviewEscalations 与通知', () => {
  const state = contract.createMistState({ id: () => 'ev-init', now, actorName: 'owner', actorId: 'owner' }, 'empty');
  state.market.quotations.push({
    id: 'q-direct', code: 'QT-26-100', customerId: 'c-1', customer: 'Nordic Wool', style: '大衣', currency: 'USD',
    total: 8000, status: 'pending-approval', validUntil: '2026-12-31', lines: [], createdAt: now, updatedAt: now,
    approval: {
      id: 'quotation:q-direct', status: 'pending', submittedAt: now, requesterId: 'sales-1', reviewerId: 'mgr',
      reviewerIds: ['mgr', 'gm'], details: [], fileIds: [],
    },
  } as any);
  const reason = '特殊账期需高层拍板-SENTINEL';
  const out = contract.applyMistCommand(state, { type: 'review.escalate', payload: { reviewId: 'quotation:q-direct', reason } }, { id: () => 'esc-1', now, actorName: '主管', actorId: 'mgr' });
  expect(out.state.reviewEscalations?.['quotation:q-direct']?.reason).toBe(reason);
  expect(out.state.events[0].text).toContain('审批提级上报：');
  expect(out.state.events[0].text).not.toContain(reason);
  expect(out.state.notifications[0].title).toContain(reason);
  expect(out.state.notifications[0].recipientIds).toEqual(['gm']);
});

it('W74-Fix-B: agent.proposal.create 对 null 权限非个人命令强制管理员/所有者门禁，且一律拒绝印章命令', async () => {
  const row = db.workspaces.get(workspaceId);
  row.companyId = 'company-1';
  db.companyMembers.push(
    { companyId: 'company-1', userId: 'owner', status: 'active' },
    { companyId: 'company-1', userId: 'other', status: 'active' },
  );
  auth.users.get('other')!.permissions = ['ai:chat'];
  auth.users.get('other')!.companyId = 'company-1';
  auth.users.get('owner')!.permissions = [...auth.users.get('owner')!.permissions, 'ai:chat', 'users:write'];
  auth.users.get('owner')!.companyId = 'company-1';
  row.state.memberIds = ['owner', 'other'];

  const nonAdmin = { ...actor('other'), companyId: 'company-1' };
  const admin = { ...actor('owner'), companyId: 'company-1' };
  const before = structuredClone(row.state);

  // 非管理员（即使持有 ai:chat）不能经 agent.proposal.create 提交 settings.update / member.groups.set
  for (const wrapped of [
    { type: 'settings.update', payload: { patch: { workspaceName: '篡改名称' } } },
    { type: 'member.groups.set', payload: { userId: 'other', groups: ['garment'] } },
  ]) {
    await expect(repo.execute(nonAdmin, workspaceId, {
      requestId: `prop-null-deny-${wrapped.type}`,
      expectedRevision: row.revision,
      command: { type: 'agent.proposal.create', payload: { command: wrapped, summary: ['test'] } } as any,
    })).rejects.toMatchObject({ status: 403, code: 'FORBIDDEN' });
  }
  // 即使是公司管理员本人也不能经 agent.proposal.create 提交印章命令或带用印的文档命令
  await expect(repo.execute(admin, workspaceId, {
    requestId: 'prop-seal-cmd-deny',
    expectedRevision: row.revision,
    command: { type: 'agent.proposal.create', payload: { command: { type: 'seal.disable', payload: { id: 'seal-1', reason: 'test' } }, summary: ['seal'] } } as any,
  })).rejects.toMatchObject({ status: 403, code: 'FORBIDDEN' });
  await expect(repo.execute(admin, workspaceId, {
    requestId: 'prop-seal-req-deny',
    expectedRevision: row.revision,
    command: { type: 'agent.proposal.create', payload: { command: { type: 'market.quotation.document', payload: { id: 'q-1', sealId: 'seal-1', sealReason: '盖章' } }, summary: ['stamp'] } } as any,
  })).rejects.toMatchObject({ status: 403, code: 'FORBIDDEN' });
  expect(db.workspaces.get(workspaceId).state).toEqual(before);

  // 非公司/本机工作区的非所有者同样不能提交 settings.update 提议
  const localId = (await repo.create(actor('owner'), { name: 'Local Seal Gate', seed: 'empty' })).id;
  const localRow = db.workspaces.get(localId);
  localRow.state.memberIds = ['other'];
  await expect(repo.execute(actor('other'), localId, {
    requestId: 'local-prop-null-deny',
    expectedRevision: localRow.revision,
    command: { type: 'agent.proposal.create', payload: { command: { type: 'settings.update', payload: { patch: { workspaceName: 'hack' } } }, summary: ['hack'] } } as any,
  })).rejects.toMatchObject({ status: 403, code: 'FORBIDDEN' });

  // 公司管理员经 Agent 委托可提交合法的 null 权限公司设置提议
  const adminAgent = { ...admin, actorKind: 'agent', agentMode: 'operate', agentSessionId: 'ext-admin' } as any;
  const allowed = await repo.execute(adminAgent, workspaceId, {
    requestId: 'prop-admin-ok',
    expectedRevision: row.revision,
    command: { type: 'agent.proposal.create', payload: { command: { type: 'settings.update', payload: { patch: { workspaceName: '合法更新' } } }, summary: ['更新名称'] } } as any,
  });
  expect(allowed.receipt.result.id).toBeTruthy();
});

describe('展会线索指派负责人使用当前公司成员目录', () => {
  function setupCompanyShow() {
    const row = db.workspaces.get(workspaceId);
    row.companyId = 'company-show';
    row.state.memberIds = ['owner', 'dept-head', 'sub-sales', 'peer-sales'];
    row.state.market.shows.push({
      id: 'show-1', name: '上海秋季纺织展', location: '上海', seasonId: '', startDate: '2026-10-10', endDate: '2026-10-13',
      booth: 'A12', attendees: '', cost: '0', currency: 'USD', status: 'Ongoing', fileIds: [], note: '', createdAt: now, updatedAt: now,
    });
    db.companyMembers.push(
      { companyId: 'company-show', userId: 'owner', status: 'active' },
      { companyId: 'company-show', userId: 'dept-head', status: 'active' },
      { companyId: 'company-show', userId: 'sub-sales', status: 'active' },
      { companyId: 'company-show', userId: 'peer-sales', status: 'active' },
    );
    db.accounts.set('dept-head', { displayName: '林主管', status: 'active' });
    db.accounts.set('sub-sales', { displayName: '陈业务', status: 'active' });
    db.accounts.set('peer-sales', { displayName: '王同事', status: 'active' });
    db.departments.push({ id: 'dept-sales', companyId: 'company-show', parentId: null, headId: 'dept-head' });
    db.userDepartments.set('dept-head', 'dept-sales');
    db.userDepartments.set('sub-sales', 'dept-sales');
    db.userDepartments.set('peer-sales', 'dept-sales');
    auth.users.get('owner')!.permissions = [...new Set([...auth.users.get('owner')!.permissions, 'seasons:write'])];
    auth.users.set('dept-head', { active: true, permissions: ['seasons:read', 'seasons:write'] });
    auth.users.set('sub-sales', { active: true, permissions: ['seasons:read', 'seasons:write'] });
    auth.users.set('peer-sales', { active: true, permissions: ['seasons:read', 'seasons:write'] });
    return {
      head: { ...actor('dept-head'), companyId: 'company-show' },
      sales: { ...actor('sub-sales'), companyId: 'company-show' },
      input: (ownerId: string, extra: Record<string, unknown> = {}) => ({
        name: '展会买手', company: 'Nordic Co', email: '', phone: '', demand: '羊绒大衣',
        source: 'show' as const, parentId: 'show-1', customerId: '', followUpDate: '2026-11-01',
        estimatedValue: '500', actualValue: '0', currency: 'USD', note: '', fileIds: [], ownerId, owner: '客户端伪造姓名',
        ...extra,
      }),
    };
  }

  it('部门主管经 market.showLead.save 预演与指派下属为负责人，落库服务端真实姓名快照', async () => {
    const { head, input } = setupCompanyShow();
    const createCmd: MistCommand = { type: 'market.showLead.save', payload: { input: input('sub-sales') as any } };
    const before = structuredClone(db.workspaces.get(workspaceId)), receipts = db.receipts.size;
    await repo.preview(head, workspaceId, { requestId: 'show-lead-preview', expectedRevision: before.revision, command: createCmd });
    expect(db.workspaces.get(workspaceId)).toEqual(before);
    expect(db.receipts.size).toBe(receipts);

    const created = await repo.execute(head, workspaceId, { requestId: 'show-lead-assign', expectedRevision: before.revision, command: createCmd });
    const leadId = created.receipt.result.id!;
    let lead = db.workspaces.get(workspaceId).state.market.leads.find((item: any) => item.id === leadId);
    expect(lead).toMatchObject({ ownerId: 'sub-sales', owner: '陈业务', source: 'show' });

    const editCmd: MistCommand = { type: 'market.showLead.save', payload: { id: leadId, input: input('peer-sales', { note: '改派同部门业务' }) as any } };
    await repo.execute(head, workspaceId, { requestId: 'show-lead-reassign', expectedRevision: db.workspaces.get(workspaceId).revision, command: editCmd });
    lead = db.workspaces.get(workspaceId).state.market.leads.find((item: any) => item.id === leadId);
    expect(lead).toMatchObject({ ownerId: 'peer-sales', owner: '王同事', note: '改派同部门业务' });
  });

  it('普通业务员经 market.showLead.save 越权指派他人仍被 403 拦截，且主管不能指派已停用下属', async () => {
    const { head, sales, input } = setupCompanyShow();
    const before = structuredClone(db.workspaces.get(workspaceId)), receipts = db.receipts.size;
    await expect(repo.execute(sales, workspaceId, {
      requestId: 'show-lead-sales-forbidden',
      expectedRevision: before.revision,
      command: { type: 'market.showLead.save', payload: { input: input('peer-sales') as any } },
    })).rejects.toMatchObject({ status: 403, code: 'FORBIDDEN' });
    expect(db.workspaces.get(workspaceId)).toEqual(before);
    expect(db.receipts.size).toBe(receipts);

    db.accounts.set('sub-sales', { displayName: '陈业务', status: 'disabled' });
    // 部门主管在 earlyScope 层即被拒绝（停用账号已移出可管理范围）
    await expect(repo.execute(head, workspaceId, {
      requestId: 'show-lead-inactive-head-denied',
      expectedRevision: before.revision,
      command: { type: 'market.showLead.save', payload: { input: input('sub-sales') as any } },
    })).rejects.toMatchObject({ status: 403, code: 'FORBIDDEN' });
    // 公司所有者（roles: ['owner']）绕过 earlyScope 后仍由成员目录 resolveMember 拒绝已停用账号（公司有效名册不包含 disabled 账号）
    await expect(repo.execute({ ...testActor('owner'), companyId: 'company-show', authorizationLoaded: true as const }, workspaceId, {
      requestId: 'show-lead-inactive-owner-denied',
      expectedRevision: before.revision,
      command: { type: 'market.showLead.save', payload: { input: input('sub-sales') as any } },
    })).rejects.toThrow(/本公司的成员账号/);
    expect(db.workspaces.get(workspaceId)).toEqual(before);
    expect(db.receipts.size).toBe(receipts);
  });
});
