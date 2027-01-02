import { describe, expect, it } from 'vitest';
import type { TokenPayload } from '../auth/service';
import { createMistState, mistCommandPermission, type MistFile } from '../shared/mistWorkspace';
import { canReadFile, canReadTarget, hiddenSections, projectState, MIST_READ_SECTIONS, maskCommandOutputText, maskProcurementPriceInput, maskProcurementPriceText, maskSensitiveCommandInput, maskSupplierPayeeSnapshot, maskTaxBaseInput } from './access';
import { DEFAULT_ROLE_PERMISSION_MATRIX, SYSTEM_ROLE_IDS, type SystemRoleId } from '../_shared/rolePermissionMatrix';
import { createAgentCommandAudit } from './agentAudit';
import { projectAgentAudit } from './agentAuditRead';

const context = { id: () => 'test-record', now: '2026-10-14T00:00:00Z', actorName: '测试' };
const empty = () => createMistState(context, 'empty');
const actor = (permissions: string[], userId = 'member'): TokenPayload => ({ userId, roles: [], permissions, authorizationLoaded: true, departmentIds: [] } as TokenPayload);
const file = (id: string, uploadedBy?: string): MistFile => ({ id, name: id + '.pdf', mimeType: 'application/pdf', size: 10, storageKey: 'space/' + id, createdAt: context.now, uploadedBy });

function orderFlowFixture(){
 const state=empty();state.orders=[{id:'own',code:'SO-OWN',ownerId:'member',owner:'业务员',type:'fabric'},{id:'peer',code:'SO-PEER',ownerId:'member',owner:'业务员',type:'fabric'}] as any;
 state.orderLines=[{id:'line',orderId:'own',qty:6,unit:'米',price:9},{id:'copy',orderId:'peer',qty:4,unit:'米',price:9}] as any;
 state.events=[{id:'flow',entityType:'order',entityId:'own',actor:'业务员',at:context.now,text:'拆分订单：A 4 米；分批',fileIds:[],orderFlow:{action:'split',sourceOrderId:'own',targetOrderId:'peer',lines:[{sourceLineId:'line',targetLineId:'copy',quantity:4,unit:'米'}]}} as any];return state;
}
it('removes the whole counterpart packet after row scope hides the other owner without rewriting raw history',()=>{
 const state=orderFlowFixture();state.orders[1].ownerId='other-owner';const raw=structuredClone(state);
 const view=projectState(state,actor(['orders:read']),empty,undefined,{userIds:['member'],teamIds:[]}).state;
 expect(view.orders.map(o=>o.id)).toEqual(['own']);expect(view.orders[0].ownerId).toBe('member');expect(view.events).toHaveLength(1);expect((view.events[0] as any).orderFlow).toBeUndefined();expect(view.events[0].text).toBe(raw.events[0].text);expect(JSON.stringify(view.events)).not.toContain('peer');expect(state).toEqual(raw);
});
it('whitelists visible movement facts and does not smuggle price/cost/amount fields through history metadata',()=>{
 const state=orderFlowFixture(),flow=(state.events[0] as any).orderFlow;flow.cost=717;flow.amount=81;flow.lines[0].price=9;flow.lines[0].supplierCost=7;const raw=structuredClone(state);
 const view=projectState(state,actor(['orders:read']),empty).state;
 expect((view.events[0] as any).orderFlow).toEqual({action:'split',sourceOrderId:'own',targetOrderId:'peer',lines:[{sourceLineId:'line',targetLineId:'copy',quantity:4,unit:'米'}]});expect(view.orders.map(o=>o.ownerId)).toEqual(['member','member']);expect(view.fulfillment.purchases).toEqual([]);expect(state).toEqual(raw);
});

describe('按已有业务查看权限投影，不因成员资格扩大权限', () => {
  it('keeps QC reading independent from writing and withholds QC records when read permission is absent', () => {
    const state = empty();
    state.fulfillment.qcTasks = [{ id: 'quality-task' }] as any;
    state.fulfillment.qcReports = [{ id: 'quality-report' }] as any;
    const reader = projectState(state, actor(['qc:read']), empty).state;
    expect(reader.fulfillment.qcTasks).toHaveLength(1);
    expect(reader.fulfillment.qcReports).toHaveLength(1);
    const denied = projectState(state, actor(['qc:write']), empty).state;
    expect(denied.fulfillment.qcTasks).toEqual([]);
    expect(denied.fulfillment.qcReports).toEqual([]);
  });
  it('所有业务集合都有明确读规则，未来增加集合不能静默开放给成员', () => {
    const state = empty(), paths = new Set(MIST_READ_SECTIONS.flatMap(section => section.paths.map(path => path.join('.'))));
    const shared = new Set(['schemaVersion', 'workspaceArchive', 'settings', 'files', 'events', 'tasks', 'notifications', 'calendar', 'reviewerIds', 'memberIds', 'members', 'memberLog']);
    for (const key of Object.keys(state).filter(key => !shared.has(key))) {
      if (['market', 'platform', 'fulfillment'].includes(key)) for (const child of Object.keys((state as any)[key])) expect(paths.has(key + '.' + child), key + '.' + child).toBe(true);
      else expect(paths.has(key), key).toBe(true);
    }
  });
  it('报价查看不能开放整组产品、供应商、营销或员工档案，原状态不被裁剪写回', () => {
    const state = empty();
    for (const key of Object.keys(state.market)) (state.market as any)[key] = [{ id: key }];
    state.platform.employees = [{ id: 'employee-private' }] as any;
    const original = structuredClone(state), result = projectState(state, actor(['quotations:read']), empty, 'owner');
    expect(result.state.market.quotations).toHaveLength(1);
    for (const key of Object.keys(state.market).filter(key => key !== 'quotations')) expect((result.state.market as any)[key]).toEqual([]);
    expect(result.state.platform.employees).toEqual([]);
    expect(result.hidden.map(section => section.key)).toContain('employees');
    expect(state).toEqual(original);
  });

  it('采购查看不能顺便开放库存、生产、质检或出运集合', () => {
    const state = empty();
    for (const key of Object.keys(state.fulfillment)) (state.fulfillment as any)[key] = [{ id: key }];
    const visible = projectState(state, actor(['procurement:read']), empty, 'owner').state;
    expect(visible.fulfillment.purchases).toHaveLength(1);
    expect(visible.fulfillment.receipts).toHaveLength(1);
    for (const key of Object.keys(state.fulfillment).filter(key => !['purchases', 'receipts'].includes(key))) expect((visible.fulfillment as any)[key]).toEqual([]);
  });

  it('仅有财务总览权限不能通过资金归属、事件和提醒绕过票款查看权限', () => {
    const state = empty();
    state.orderFunding = { assignments: [{ id: 'hidden-funding', amount: 8888 }] } as any;
    state.events = ['finance', 'invoice', 'payment', 'payable', 'orderFunding', 'unclassified-private'].map(entityType => ({ id: entityType, entityType, entityId: 'hidden', actor: '财务', at: context.now, text: '银行流水 SECRET-BANK', fileIds: [] }));
    state.tasks = [{ id: 'hidden-task', title: '付款 SECRET-BANK', due: '', done: false, kind: 'finance', target: { view: 'finance' } }] as any;
    state.notifications = [{ id: 'hidden-notice', title: '付款 SECRET-BANK', target: { view: 'payables' } }] as any;
    state.calendar = [{ id: 'hidden-calendar', title: '付款 SECRET-BANK', target: { view: 'funding' } }] as any;
    const visible = projectState(state, actor(['finance:read']), empty, 'owner').state;
    expect(visible.events).toEqual([]);
    expect(visible.tasks).toEqual([]);
    expect(visible.notifications).toEqual([]);
    expect(visible.calendar).toEqual([]);
    expect(JSON.stringify(visible)).not.toContain('SECRET-BANK');
    expect(JSON.stringify(visible.orderFunding)).not.toContain('hidden-funding');
  });

  it('未引用的历史附件只给所有者；新上传的未引用附件只给上传人及所有者', () => {
    const state = empty();
    state.files = [file('legacy-unattached'), file('member-upload', 'member'), file('other-upload', 'other')];
    expect(projectState(state, actor(['*']), empty, 'owner').state.files.map(item => item.id)).toEqual(['member-upload']);
    expect(projectState(state, actor(['*'], 'owner'), empty, 'owner').state.files).toHaveLength(3);
    expect(canReadFile(state, actor(['*']), 'legacy-unattached', empty, 'owner')).toBe(false);
  });

  it('隐藏来源附件不可下载，近似文本不能重新开放；可见来源附件仍可使用', () => {
    const state = empty();
    state.files = [file('finance-file', 'member'), file('product-file', 'owner')];
    state.payables = { bills: [{ id: 'bill', fileIds: ['finance-file'] }], payments: [], allocations: [] } as any;
    state.devs = [{ id: 'dev', fileIds: ['product-file'], note: '前缀 finance-file 后缀' }] as any;
    const member = actor(['products:read']);
    expect(projectState(state, member, empty, 'owner').state.files.map(item => item.id)).toEqual(['product-file']);
    expect(canReadFile(state, member, 'finance-file', empty, 'owner')).toBe(false);
    expect(canReadFile(state, member, 'product-file', empty, 'owner')).toBe(true);
  });

  it('权限上限撤销查看权限后，即使原来有全部权限也仍会隐藏', () => {
    const state = empty();
    state.invoices = [{ id: 'private-invoice' }] as any;
    const subject = { ...actor(['*']), permissionCeiling: ['orders:read'] } as TokenPayload;
    expect(projectState(state, subject, empty, 'owner').state.invoices).toEqual([]);
  });

  it('keeps a development invoice original readable through either authorised source, without opening it to unrelated roles', () => {
    const state = empty();
    state.files = [file('development-original', 'issuer')];
    state.devs = [{ id: 'dev', billing: { makingFees: [], invoices: [{ invoiceId: 'di', fileIds: ['development-original'] }] } }] as any;
    state.invoices = [{ id: 'di', devId: 'dev', fileIds: ['development-original'] }] as any;
    expect(canReadFile(state, actor(['invoices:read']), 'development-original', empty, 'owner')).toBe(true);
    expect(canReadFile(state, actor(['products:read']), 'development-original', empty, 'owner')).toBe(true);
    expect(canReadFile(state, actor(['orders:read']), 'development-original', empty, 'owner')).toBe(false);
  });
});

it('keeps replacement customs valuation and tax attachments behind customs reading, independent of order/claim visibility',()=>{
 const state=empty();state.files.push(file('replacement-contract'),file('tax-proof'),file('private-claim'));
 state.orders.push({id:'replacement-order',replacementSource:{schemaVersion:1,claimId:'claim',dispositionId:'disp'},governance:{contract:{confirmationFileIds:['replacement-contract']}}} as any);
 state.platform.claims.push({id:'claim',fileIds:['private-claim']} as any);
 state.fulfillment.customs.push({id:'declaration',replacementReviews:[{orderId:'replacement-order',taxHandling:'原单税务资料',fileIds:['tax-proof']}]} as any);
 state.events.push({id:'customs-event',entityType:'customs',entityId:'declaration',fileIds:['tax-proof']} as any);
 const orderReader=projectState(state,actor(['orders:read']),empty).state;expect(orderReader.orders[0].replacementSource).toMatchObject({claimId:'claim'});expect(orderReader.platform.claims).toEqual([]);expect(orderReader.fulfillment.customs).toEqual([]);expect(orderReader.files.map(f=>f.id)).toEqual(['replacement-contract']);
 const claimReader=projectState(state,actor(['aftersales:read']),empty).state;expect(claimReader.files.map(f=>f.id)).toEqual(['private-claim']);
 const customsReader=projectState(state,actor(['customs:read']),empty).state;expect(customsReader.fulfillment.customs[0].replacementReviews).toHaveLength(1);expect(customsReader.files.map(f=>f.id)).toEqual(['tax-proof']);
});

describe('lead follow-up history projection', () => {
  it('ships nested followUps with marketing read access, and hides them without read access', () => {
    const state = empty(), followUps = [{ at: context.now, actor: '经办人', actorId: 'sales', status: 'Following', note: '客户要求寄样' }];
    state.market.leads = [{ id: 'lead', source: 'show', note: '最初说明', followUps }, { id: 'legacy', source: 'campaign', note: '旧线索说明' }] as any;
    const before = structuredClone(state);
    const visible = projectState(state, actor(['marketing:read']), empty).state;
    expect(visible.market.leads[0].followUps).toEqual(followUps);
    expect(visible.market.leads[1].followUps).toBeUndefined();
    const scoped = projectState(state, actor(['marketing:read']), empty, 'owner', { userIds: ['member'], teamIds: [] }).state;
    expect(scoped.market.leads[0].followUps).toEqual(followUps);
    expect(projectState(state, actor(['marketing:write']), empty).state.market.leads).toEqual([]);
    expect(projectState(state, actor(['seasons:read']), empty).state.market.leads).toEqual([]);
    expect(state).toEqual(before);
  });
});

it('gives invoice readers only the linked payment-anchor date without granting transport or POD contents',()=>{
 const s=empty(),condition={kind:'deliveryAcceptance' as const,days:30,terms:'交付验收后30天付款'};
 s.invoices.push({id:'ar-condition',code:'CI-C',orderId:'o',order:'SO-C',customer:'Buyer',currency:'USD',due:'',amount:100,open:100,financeStatus:'confirmed',sourceDocumentId:'ci-condition',receivableDueCondition:condition});
 s.fulfillment.documents.push({id:'ci-condition',type:'CI',status:'issued',orderId:'o',invoiceId:'ar-condition',shipmentId:'ship-condition',receivableDueCondition:condition} as any);
 s.fulfillment.shipments.push({id:'ship-condition',lines:[],delivered:{at:'2026-10-20T10:00:00Z',receiver:'POD-SECRET-RECEIVER',evidence:'POD-SECRET-CONTENT',fileIds:['secret-pod'],recordedBy:'Ops'}} as any);
 const before=structuredClone(s),view=projectState(s,actor(['invoices:read']),empty).state;
 expect(view.invoices[0].receivableDueSource).toEqual({sourceCurrent:true,shipmentId:'ship-condition',deliveryAt:'2026-10-20T10:00:00Z'});
 expect(view.fulfillment.shipments).toEqual([]);expect(view.fulfillment.documents).toEqual([]);expect(JSON.stringify(view)).not.toContain('POD-SECRET');expect(JSON.stringify(view)).not.toContain('secret-pod');expect(s).toEqual(before);
 expect(projectState(s,actor(['shipments:read']),empty).state.invoices).toEqual([]);
});

it('keeps new unlinked assistant drafts on the author account and gates order-linked drafts on orders:read and visible orders', () => {
  const state = empty(), base = { title: '业务备忘', content: '本地模拟', createdAt: context.now };
  state.orders = [{ id: 'order', code: 'SO-1', customerId: 'c1', customer: 'Acme', ownerId: 'peer', lines: 1, total: 100, currency: 'USD', due: '2026-12-01', type: 'garment', checklist: [], handoffAt: null, createdAt: context.now, updatedAt: context.now } as any];
  state.platform.assistantDrafts = [
    { ...base, id: 'mine', orderId: '', ownerId: 'author' },
    { ...base, id: 'other', orderId: '', ownerId: 'peer' },
    { ...base, id: 'linked', orderId: 'order', ownerId: 'peer' },
    { ...base, id: 'legacy', orderId: '' },
  ];
  const before = structuredClone(state);
  const mineNoOrders = projectState(state, actor(['ai:chat'], 'author'), empty).state.platform.assistantDrafts;
  const mineWithOrders = projectState(state, actor(['ai:chat', 'orders:read'], 'author'), empty).state.platform.assistantDrafts;
  const unassignedNoOrders = projectState(state, actor(['ai:chat', 'company:admin'], 'another'), empty).state.platform.assistantDrafts;
  const unassignedWithOrders = projectState(state, actor(['ai:chat', 'orders:read'], 'another'), empty).state.platform.assistantDrafts;
  expect(mineNoOrders.map(r => r.id)).toEqual(['mine', 'legacy']);
  expect(mineWithOrders.map(r => r.id)).toEqual(['mine', 'linked', 'legacy']);
  expect(unassignedNoOrders.map(r => r.id)).toEqual(['legacy']);
  expect(unassignedWithOrders.map(r => r.id)).toEqual(['linked', 'legacy']);
  expect(projectState(state, actor([], 'author'), empty).state.platform.assistantDrafts).toEqual([]);
  expect(state).toEqual(before);
});

it('isolates personal tasks to the assigned owner even for privileged roles and gates customerStatement/letterOfCredit events', () => {
  const state = empty();
  state.tasks = [
    { id: 't-personal-mine', kind: 'personal', title: '我的个人备忘', assigneeIds: ['alice'], status: 'todo' },
    { id: 't-personal-other', kind: 'personal', title: '他人隐私待办', assigneeIds: ['bob'], status: 'todo' },
    { id: 't-personal-unassigned', kind: 'personal', title: '无指派个人待办', assigneeIds: [], status: 'todo' },
    { id: 't-biz', kind: 'approval', title: '业务待办', assigneeIds: ['bob'], status: 'todo' },
  ] as any;
  state.events = [
    { id: 'e-stmt', entityType: 'customerStatement', entityId: 'stmt-1', text: '客户对账单已签发' },
    { id: 'e-lc', entityType: 'letterOfCredit', entityId: 'lc-1', text: '信用证已登记' },
  ] as any;
  const before = structuredClone(state);
  const aliceAdmin = projectState(state, actor(['*'], 'alice'), empty, 'owner').state;
  expect(aliceAdmin.tasks.map((t: any) => t.id)).toEqual(['t-personal-mine', 't-biz']);
  const bobSales = projectState(state, actor(['orders:read'], 'bob'), empty, 'sales', { actorId: 'bob', userIds: ['bob'], teamIds: [] }).state;
  expect(bobSales.tasks.map((t: any) => t.id)).toEqual(['t-personal-other', 't-biz']);
  const invReader = projectState(state, actor(['invoices:read'], 'fin'), empty).state;
  expect(invReader.events.map((e: any) => e.id)).toEqual(['e-stmt']);
  const customsReader = projectState(state, actor(['customs:read'], 'doc'), empty).state;
  expect(customsReader.events.map((e: any) => e.id)).toEqual(['e-lc']);
  const orderOnly = projectState(state, actor(['orders:read'], 'ops'), empty).state;
  expect(orderOnly.events).toEqual([]);
  expect(state).toEqual(before);
});

it('hides other users personal task events even for full-permission admin/owner (P0-1)', () => {
  const state = empty();
  state.tasks = [
    { id: 't-personal-alice', kind: 'personal', title: 'Alice 私人备忘', assigneeIds: ['alice'], target: { view: 'cockpit' } },
    { id: 't-personal-bob', kind: 'personal', title: 'Bob 私人薪资谈判', assigneeIds: ['bob'], target: { view: 'cockpit' } },
    { id: 't-biz', kind: 'approval', title: '公开业务待办', assigneeIds: ['bob'], target: { view: 'orders/detail', id: 'o1' } },
  ] as any;
  state.events = [
    { id: 'ev-alice', entityType: 'task', entityId: 't-personal-alice', actor: 'Alice', at: context.now, text: '调整事项 Alice 私人备忘', fileIds: [] },
    { id: 'ev-bob', entityType: 'task', entityId: 't-personal-bob', actor: 'Bob', at: context.now, text: '调整事项 Bob 私人薪资谈判', fileIds: [] },
    { id: 'ev-deleted', entityType: 'task', entityId: 't-personal-deleted', actor: 'Bob', at: context.now, text: '调整事项 已删私人事项', fileIds: [] },
    { id: 'ev-biz', entityType: 'task', entityId: 't-biz', actor: 'Bob', at: context.now, text: '调整事项 公开业务待办', fileIds: [] },
  ];
  const fullAdmin = { ...actor([], 'alice'), roles: ['owner'] } as unknown as TokenPayload;
  const adminView = projectState(state, fullAdmin, empty, 'alice').state;
  expect(adminView.events.map(e => e.id)).toEqual(['ev-alice', 'ev-biz']);
  expect(JSON.stringify(adminView.events)).not.toContain('私人薪资谈判');
  expect(JSON.stringify(adminView.events)).not.toContain('已删私人事项');
});

it('fail-closes email events on whitelist so purged private email history never leaks to other accounts (P0-2)', () => {
  const state = empty();
  state.email = {
    accounts: [
      { id: 'acc-alice', kind: 'personal', ownerId: 'alice', address: 'alice@example.com' },
      { id: 'acc-bob', kind: 'personal', ownerId: 'bob', address: 'bob@example.com' },
    ],
    messages: [
      { id: 'msg-alice', accountId: 'acc-alice', subject: 'Alice mail' },
    ],
    drafts: [],
    sends: [],
    templates: [{ id: 'tpl-shared', name: '标准报价模板' }],
  } as any;
  state.events = [
    { id: 'ev-alice-msg', entityType: 'email', entityId: 'msg-alice', actor: 'Alice', at: context.now, text: '归档邮件 Alice mail', fileIds: [] },
    { id: 'ev-bob-purged', entityType: 'email', entityId: 'msg-bob-purged', actor: 'Bob', at: context.now, text: '删除邮件 机密底价合同', fileIds: [] },
    { id: 'ev-tpl', entityType: 'email', entityId: 'tpl-shared', actor: 'Bob', at: context.now, text: '新增邮件模板 标准报价模板', fileIds: [] },
  ];
  // 即使 Bob 的邮件已 purge 且 Bob 账号被删（denied.size === 0），Alice 也绝不能看到已 purge 的私密邮件事件
  const aliceWithBobAccount = projectState(state, actor(['emails:read'], 'alice'), empty).state;
  expect(aliceWithBobAccount.events.map(e => e.id)).toEqual(['ev-alice-msg', 'ev-tpl']);
  expect(JSON.stringify(aliceWithBobAccount.events)).not.toContain('机密底价合同');

  const noDeniedState = structuredClone(state);
  noDeniedState.email.accounts = [noDeniedState.email.accounts[0]];
  const aliceNoDenied = projectState(noDeniedState, actor(['emails:read'], 'alice'), empty).state;
  expect(aliceNoDenied.events.map(e => e.id)).toEqual(['ev-alice-msg', 'ev-tpl']);
});

it('retains purchase/rfq, visible task, and visible approval events for non-superadmin roles while blocking hidden modules (P0-3 / P1-1)', () => {
  const state = empty();
  state.orders = [{ id: 'o1', code: 'SO-1', governance: { cancellation: { id: 'can-1', status: 'pending' } } }] as any;
  state.orderLines = [{ id: 'l1', orderId: 'o1', closure: { id: 'cl-1', status: 'pending' }, overShips: [{ id: 'os-1', status: 'pending' }] }] as any;
  state.fulfillment.purchases = [{ id: 'po-1', code: 'PO-1', amendments: [{ id: 'am-1', state: 'pending' }] }] as any;
  state.rfqs = [{ id: 'rfq-1', code: 'RFQ-1' }] as any;
  state.payables = { bills: [], payments: [], allocations: [], plans: [], requests: [{ id: 'pay-req-1', code: 'PR-1' }], reversals: [], settlements: [], deductions: [], prepaymentMoves: [] } as any;
  state.tasks = [
    { id: 't-own', kind: 'personal', title: '我的待办', assigneeIds: ['buyer'], target: { view: 'cockpit' } },
    { id: 't-ord', kind: 'order', title: '订单待办', assigneeIds: ['buyer'], target: { view: 'orders/detail', id: 'o1' } },
    { id: 't-pay', kind: 'payable', title: '应付机密待办', assigneeIds: ['fin'], target: { view: 'payables', id: 'pay-req-1' } },
  ] as any;
  state.events = [
    { id: 'ev-proc', entityType: 'procurement', entityId: 'po-1', actor: '采购', at: context.now, text: '采购合同 单价 88 CNY', fileIds: [] },
    { id: 'ev-purch', entityType: 'purchase', entityId: 'po-1', actor: '采购', at: context.now, text: '合同确认 单价 88 CNY', fileIds: [] },
    { id: 'ev-rfq', entityType: 'rfq', entityId: 'rfq-1', actor: '采购', at: context.now, text: '询价单报价 92 USD/米', fileIds: [] },
    { id: 'ev-t-own', entityType: 'task', entityId: 't-own', actor: '买手', at: context.now, text: '调整事项 我的待办', fileIds: [] },
    { id: 'ev-t-ord', entityType: 'task', entityId: 't-ord', actor: '买手', at: context.now, text: '调整事项 订单待办', fileIds: [] },
    { id: 'ev-t-pay', entityType: 'task', entityId: 't-pay', actor: '财务', at: context.now, text: '调整事项 应付机密待办', fileIds: [] },
    { id: 'ev-ap-order', entityType: 'approval', entityId: 'o1', actor: '主管', at: context.now, text: '订单提级', fileIds: [] },
    { id: 'ev-ap-cancel', entityType: 'approval', entityId: 'o1#cancel:can-1', actor: '主管', at: context.now, text: '取消订单提级', fileIds: [] },
    { id: 'ev-ap-close', entityType: 'approval', entityId: 'o1#close:l1', actor: '主管', at: context.now, text: '结案提级', fileIds: [] },
    { id: 'ev-ap-over', entityType: 'approval', entityId: 'o1#overship:os-1', actor: '主管', at: context.now, text: '超量出运提级', fileIds: [] },
    { id: 'ev-ap-amend', entityType: 'approval', entityId: 'am-1', actor: '主管', at: context.now, text: '采购变更提级', fileIds: [] },
    { id: 'ev-ap-pay', entityType: 'approval', entityId: 'pay-req-1', actor: '财务主管', at: context.now, text: '机密大额付款提级', fileIds: [] },
  ];
  const view = projectState(state, actor(['orders:read', 'procurement:read'], 'buyer'), empty).state;
  expect(view.events.map(e => e.id)).toEqual([
    'ev-proc', 'ev-purch', 'ev-rfq',
    'ev-t-own', 'ev-t-ord',
    'ev-ap-order', 'ev-ap-cancel', 'ev-ap-close', 'ev-ap-over', 'ev-ap-amend',
  ]);
  // 无 procurement:write / reports:admin 时 purchase/rfq 事件中的明文价格同样按 H2 脱敏
  expect(view.events.find(e => e.id === 'ev-purch')?.text).not.toContain('88 CNY');
  expect(view.events.find(e => e.id === 'ev-rfq')?.text).not.toContain('92 USD');
  expect(JSON.stringify(view.events)).not.toContain('应付机密待办');
  expect(JSON.stringify(view.events)).not.toContain('机密大额付款提级');
});

it('strips tenant-private fabric costing materials, standards and snapshots when pricing:read is absent', () => {
  const state = createMistState(context, 'empty');
  state.platform = {
    ...(state.platform as any),
    fabricCostMaterials: [{ id: 'mat-1', name: '合成纤维 A', fiberKey: 'fiber_a', pricePerKg: 120, currency: 'CNY', updatedAt: context.now, updatedBy: '管理员' }],
    fabricCostStandards: [{ id: 'std-1', supplierName: '合成测试染织厂 A', version: 1, active: true, effectiveFrom: '2026-12-01' }],
    fabricCostSnapshots: [{ id: 'snap-1', code: 'FC-2612-001', standardName: '合成测试染织厂 A', finalExFactoryPriceCny: 68 }],
  } as any;
  const hidden = projectState(state, actor(['orders:read', 'qc:read'], 'qc-user'), empty).state;
  expect(hidden.platform?.fabricCostMaterials).toEqual([]);
  expect(hidden.platform?.fabricCostStandards).toEqual([]);
  expect(hidden.platform?.fabricCostSnapshots).toEqual([]);
  const allowed = projectState(state, actor(['pricing:read'], 'sales-user'), empty).state;
  expect(allowed.platform?.fabricCostMaterials).toHaveLength(1);
  expect(allowed.platform?.fabricCostStandards).toHaveLength(1);
  expect(allowed.platform?.fabricCostSnapshots).toHaveLength(1);
});

describe('Wave 27 Track 1: reviewEscalations 与 market.marginFloors 读投影权限隔离', () => {
  it('projectState 对所有角色彻底剥离 reviewEscalations，且不改写原始状态', () => {
    const state = empty();
    state.reviewEscalations = {
      'quote:rev-secret-1': {
        reviewId: 'quote:rev-secret-1',
        escalatedBy: 'mgr-a',
        escalatedByName: '张主管',
        escalatedAt: context.now,
        reason: '底价机密：客户压价低于 8% 毛利红线，需老板特批',
      },
    };
    const raw = structuredClone(state);
    const roles: Array<{ perms: string[]; id: string; scope?: { userIds: string[]; teamIds: string[] } }> = [
      { perms: ['inventory:read'], id: 'warehouse' },
      { perms: ['qc:read'], id: 'qc' },
      { perms: ['hr:read', 'hr:write'], id: 'hr' },
      { perms: ['orders:read', 'quotations:read'], id: 'sales-b', scope: { userIds: ['sales-b'], teamIds: [] } },
      { perms: ['*'], id: 'owner' },
    ];
    for (const r of roles) {
      const projected = projectState(state, actor(r.perms, r.id), empty, 'owner', r.scope).state;
      expect(projected.reviewEscalations).toBeUndefined();
      expect('reviewEscalations' in projected).toBe(false);
      expect(JSON.stringify(projected)).not.toContain('毛利红线');
    }
    expect(state).toEqual(raw);
  });

  it('无 pricing:read 时 projectState 与 agentAuditRead 均隐藏 market.marginFloors，持有 pricing:read 时可读', () => {
    const before = empty();
    const after = structuredClone(before);
    after.market.marginFloors = [
      {
        id: 'mf-1',
        family: 'garment',
        version: 1,
        minMarginPercent: '18.5',
        effectiveFrom: '2026-12-01',
        reason: '年度董事定价底线机密',
        createdAt: context.now,
        createdBy: '总经理',
        createdById: 'gm',
      },
    ];
    const raw = structuredClone(after);

    // 无 pricing:read（即使拥有报价/订单/质检/人事/仓库权限）均拿不到 marginFloors
    for (const perms of [['quotations:read', 'orders:read'], ['qc:read'], ['inventory:read'], ['hr:read']]) {
      const hidden = projectState(after, actor(perms, 'viewer'), empty, 'owner').state;
      expect(hidden.market.marginFloors).toEqual([]);
      expect(JSON.stringify(hidden)).not.toContain('年度董事定价底线机密');
      expect(JSON.stringify(hidden)).not.toContain('18.5');
    }

    // 仅有 pricing:read 但缺 sensitive:profit 时，底线毛利率表仍须剥离
    const pricingOnly = projectState(after, actor(['pricing:read'], 'pricing-reader'), empty, 'owner').state;
    expect(pricingOnly.market.marginFloors).toEqual([]);
    expect(JSON.stringify(pricingOnly)).not.toContain('年度董事定价底线机密');

    // 同时持有 pricing:read 与 sensitive:profit 时完整可见
    const allowed = projectState(after, actor(['pricing:read', 'sensitive:profit'], 'pricing-profit-reader'), empty, 'owner').state;
    expect(allowed.market.marginFloors).toHaveLength(1);
    expect(allowed.market.marginFloors?.[0]).toMatchObject({ id: 'mf-1', minMarginPercent: '18.5', reason: '年度董事定价底线机密' });
    expect(after).toEqual(raw);

    // 同步核实 agentAuditRead 自动按 MIST_READ_SECTIONS.pricing 识别 market.marginFloors 权限
    const auditRecord = createAgentCommandAudit({
      workspaceId: 'ws',
      requestId: 'req-mf',
      at: context.now,
      actor: { id: 'gm', name: '总经理' },
      source: 'agent',
      agentSessionId: 'sess-1',
      phase: 'executed',
      command: { type: 'market.marginFloor.set', payload: { family: 'garment', minMarginPercent: '18.5', effectiveFrom: '2026-12-01', reason: '年度董事定价底线机密' } },
      requestedRevision: 0,
      baseRevision: 0,
      committedRevision: 1,
      before,
      after,
    });
    const noPricingActor = actor(['quotations:read', 'audit:read'], 'auditor-no-pricing');
    const hiddenAudit = projectAgentAudit(auditRecord, {
      actor: noPricingActor,
      current: after,
      visible: projectState(after, noPricingActor, empty).state,
      project: s => projectState(s, noPricingActor, empty).state,
      permission: c => mistCommandPermission(c),
      unrestricted: true,
      offset: 0,
      limit: 50,
      includeCommand: true,
    });
    expect(hiddenAudit.changes).toEqual([]);
    expect(hiddenAudit.detailsRestricted).toBe(true);
    expect(hiddenAudit.commandAvailable).toBe(false);
    expect(JSON.stringify(hiddenAudit)).not.toContain('年度董事定价底线机密');

    const pricingActor = actor(['pricing:read', 'sensitive:profit', 'audit:read'], 'auditor-pricing');
    const visibleAudit = projectAgentAudit(auditRecord, {
      actor: pricingActor,
      current: after,
      visible: projectState(after, pricingActor, empty).state,
      project: s => projectState(s, pricingActor, empty).state,
      permission: c => mistCommandPermission(c),
      unrestricted: true,
      offset: 0,
      limit: 50,
      includeCommand: true,
    });
    expect(visibleAudit.changes.length).toBeGreaterThan(0);
    expect(JSON.stringify(visibleAudit.changes)).toContain('18.5');
  });

  it('redacts company-wide season.review amounts and orderCount for scoped or non-admin readers without mutating source state', () => {
    const state = empty();
    state.market.seasons = [
      {
        id: 'season-aw26',
        code: 'AW26',
        name: '2026 秋冬',
        startDate: '2026-01-01',
        endDate: '2026-12-31',
        status: 'Closed',
        milestones: [],
        createdAt: context.now,
        updatedAt: context.now,
        fileIds: [],
        note: '季末复盘摘要',
        review: {
          at: context.now,
          orderCount: 18,
          developmentCount: 7,
          productCount: 11,
          amounts: [
            { currency: 'USD', amount: '987654.32' },
            { currency: 'EUR', amount: '123456.78' },
          ],
        },
      },
      {
        id: 'season-ss27',
        code: 'SS27',
        name: '2027 春夏',
        startDate: '2027-01-01',
        endDate: '2027-06-30',
        status: 'Planning',
        milestones: [],
        createdAt: context.now,
        updatedAt: context.now,
        fileIds: [],
        note: '',
      },
    ];
    const original = structuredClone(state);

    // 1) 仅有 seasons:read（无 orders:read 与 reports:admin）
    const seasonsOnly = projectState(state, actor(['seasons:read'], 'viewer-seasons'), empty, 'owner').state;
    expect(seasonsOnly.market.seasons[0].review).toEqual({
      at: context.now,
      orderCount: 0,
      developmentCount: 7,
      productCount: 11,
      amounts: [],
    });
    expect(seasonsOnly.market.seasons[1].review).toBeUndefined();
    expect(JSON.stringify(seasonsOnly.market.seasons)).not.toContain('987654.32');
    expect(JSON.stringify(seasonsOnly.market.seasons)).not.toContain('123456.78');

    // 2) 有 seasons:read + orders:read 但无 reports:admin（全公司未受限）
    const noReportsAdmin = projectState(state, actor(['seasons:read', 'orders:read'], 'viewer-orders'), empty, 'owner').state;
    expect(noReportsAdmin.market.seasons[0].review).toMatchObject({ orderCount: 0, amounts: [], developmentCount: 7, productCount: 11 });

    // 3) 有 seasons:read + reports:admin 但无 orders:read
    const noOrdersRead = projectState(state, actor(['seasons:read', 'reports:admin'], 'viewer-report'), empty, 'owner').state;
    expect(noOrdersRead.market.seasons[0].review).toMatchObject({ orderCount: 0, amounts: [] });

    // 4) 有 seasons:read + orders:read + reports:admin 但处于受限团队 dataScope（如销售主管）
    const scopedManager = projectState(
      state,
      actor(['seasons:read', 'orders:read', 'reports:admin'], 'manager-1'),
      empty,
      'owner',
      { userIds: ['manager-1', 'sales-1'], teamIds: [] },
    ).state;
    expect(scopedManager.market.seasons[0].review).toMatchObject({ orderCount: 0, amounts: [], developmentCount: 7, productCount: 11 });
    expect(JSON.stringify(scopedManager.market.seasons)).not.toContain('987654.32');

    // 5) 全公司无 scope 且同时持有 seasons:read + orders:read + reports:admin：完整保留原币营收与订单数
    const companyExec = projectState(state, actor(['seasons:read', 'orders:read', 'reports:admin'], 'exec'), empty, 'owner').state;
    expect(companyExec.market.seasons[0].review).toEqual(original.market.seasons[0].review);

    // 6) 原状态绝不被任何投影污染
    expect(state).toEqual(original);
  });

  it('prunes state.periodCloses and finance period-close events unless actor holds both invoices:read and vouchers:read (P1-4)', () => {
    const state = empty();
    state.periodCloses = [
      {
        month: '2026-09',
        closedAt: '2026-10-02T00:00:00Z',
        closedBy: '林财务',
        note: '内控核对差异说明 SECRET-CLOSE-NOTE',
        reopened: {
          at: '2026-10-03T00:00:00Z',
          actor: '林财务',
          reason: '审计补录调账原因 SECRET-REOPEN-REASON',
        },
      },
    ];
    state.events = [
      {
        id: 'ev-close',
        entityType: 'finance',
        entityId: 'period:2026-09',
        actor: '林财务',
        at: context.now,
        text: '2026-09 反结账：审计补录调账原因 SECRET-REOPEN-REASON',
        fileIds: [],
      },
    ];
    const original = structuredClone(state);

    // 1) 无财务权限角色（如纯 QC）不得收到 periodCloses 或月结事件
    const qcView = projectState(state, actor(['qc:read'], 'qc-1'), empty, 'owner').state;
    expect(qcView.periodCloses).toEqual([]);
    expect(qcView.events).toEqual([]);
    expect(JSON.stringify(qcView)).not.toContain('SECRET-CLOSE-NOTE');
    expect(JSON.stringify(qcView)).not.toContain('SECRET-REOPEN-REASON');

    // 2) 仅持有 invoices:read（缺 vouchers:read）同样不得收到 periodCloses
    const invOnly = projectState(state, actor(['invoices:read'], 'inv-only'), empty, 'owner').state;
    expect(invOnly.periodCloses).toEqual([]);
    expect(invOnly.events).toEqual([]);
    expect(JSON.stringify(invOnly)).not.toContain('SECRET-REOPEN-REASON');

    // 3) 仅持有 vouchers:read（缺 invoices:read）同样不得收到 periodCloses
    const voucherOnly = projectState(state, actor(['vouchers:read'], 'v-only'), empty, 'owner').state;
    expect(voucherOnly.periodCloses).toEqual([]);
    expect(voucherOnly.events).toEqual([]);

    // 4) 同时持有 invoices:read + vouchers:read 的财务/合法角色完整可见
    const finView = projectState(state, actor(['invoices:read', 'vouchers:read'], 'fin-1'), empty, 'owner').state;
    expect(finView.periodCloses).toEqual(original.periodCloses);
    expect(finView.events).toEqual(original.events);

    // 5) 原状态绝不被污染
    expect(state).toEqual(original);
  });
});

describe('Wave 32 Track 2: P0-2 八岗位审批提级/Agent 通知读投影白名单 & P0-3 邮件 purge 投影严格白名单', () => {
  it('P0-2 preserves approvals/assistant/document-center/development/reports/dashboard/calendar/business-tools/data-center/mes targets for all non-SuperAdmin roles while fail-closing denied or unknown views', () => {
    const roleIds: SystemRoleId[] = [
      SYSTEM_ROLE_IDS.ADMIN,
      SYSTEM_ROLE_IDS.SALES_MANAGER,
      SYSTEM_ROLE_IDS.SALES,
      SYSTEM_ROLE_IDS.FINANCE,
      SYSTEM_ROLE_IDS.QC,
      SYSTEM_ROLE_IDS.LOGISTICS,
    ];
    for (const roleId of roleIds) {
      const perms = Object.keys(DEFAULT_ROLE_PERMISSION_MATRIX[roleId]);
      const roleActor = actor(perms, `user-${roleId}`);
      // 所有非总经理岗位均至少有一个隐藏分区（如 bankAccounts 或 teamReports），曾触发 targetVisibility 误杀
      expect(hiddenSections(roleActor).length, `${roleId} should have hidden sections`).toBeGreaterThan(0);

      const state = empty();
      state.notifications = [
        { id: 'n-esc', recipientIds: [roleActor.userId], title: '审批提级上报：订单审批', detail: '张主管', at: context.now, readAt: null, category: 'general', target: { view: 'approvals', id: 'order:o-1' } },
        { id: 'n-other-esc', recipientIds: ['someone-else'], title: '他人审批提级', detail: '张主管', at: context.now, readAt: null, category: 'general', target: { view: 'approvals', id: 'order:o-2' } },
        { id: 'n-agent', recipientIds: [roleActor.userId], title: 'Agent 任务待确认', detail: '小竹', at: context.now, readAt: null, category: 'general', target: { view: 'assistant', id: 'agent-t1', section: 'tasks' } },
        { id: 'n-doc', recipientIds: [roleActor.userId], title: '单证中心已签发', detail: '单证员', at: context.now, readAt: null, category: 'general', target: { view: 'document-center', id: 'doc-1' } },
        { id: 'n-dev', recipientIds: [roleActor.userId], title: '开发案进度', detail: '研发', at: context.now, readAt: null, category: 'general', target: { view: 'development', id: 'dev-1' } },
        { id: 'n-reports', recipientIds: [roleActor.userId], title: '报表中心就绪', detail: '系统', at: context.now, readAt: null, category: 'general', target: { view: 'reports' } },
        { id: 'n-dash', recipientIds: [roleActor.userId], title: '经营看板', detail: '系统', at: context.now, readAt: null, category: 'general', target: { view: 'dashboard' } },
        { id: 'n-cal', recipientIds: [roleActor.userId], title: '排期日历', detail: '系统', at: context.now, readAt: null, category: 'general', target: { view: 'calendar' } },
        { id: 'n-tools', recipientIds: [roleActor.userId], title: '业务工具提醒', detail: '系统', at: context.now, readAt: null, category: 'general', target: { view: 'business-tools' } },
        { id: 'n-dc', recipientIds: [roleActor.userId], title: '数据中心更新', detail: '系统', at: context.now, readAt: null, category: 'general', target: { view: 'data-center' } },
        { id: 'n-mes', recipientIds: [roleActor.userId], title: '委外加工进度', detail: '系统', at: context.now, readAt: null, category: 'general', target: { view: 'mes', id: 'po-1' } },
        { id: 'n-unknown', recipientIds: [roleActor.userId], title: '未知路由试探', detail: '系统', at: context.now, readAt: null, category: 'general', target: { view: 'unknown-injected-view', id: 'x' } },
      ] as any;
      state.tasks = [
        { id: 't-agent', kind: 'agent', title: '跟进 Agent 任务', due: '2026-12-20', done: false, assigneeIds: [roleActor.userId], target: { view: 'assistant', id: 'agent-t1', section: 'tasks' } },
        { id: 't-doc', kind: 'customs', title: '核对单证中心', due: '2026-12-20', done: false, assigneeIds: [roleActor.userId], target: { view: 'document-center', id: 'doc-1' } },
        { id: 't-unknown', kind: 'other', title: '未知路由待办', due: '2026-12-20', done: false, assigneeIds: [roleActor.userId], target: { view: 'unknown-injected-view' } },
      ] as any;
      state.calendar = [
        { id: 'cal-dev', title: '开发评审', date: '2026-12-20', time: '10:00', note: '', target: { view: 'development', id: 'dev-1' } },
        { id: 'cal-unknown', title: '未知日程', date: '2026-12-20', time: '11:00', note: '', target: { view: 'unknown-injected-view' } },
      ] as any;

      const view = projectState(state, roleActor, empty, 'owner').state;
      expect(view.notifications.map(n => n.id), `${roleId} notifications`).toEqual([
        'n-esc', 'n-agent', 'n-doc', 'n-dev', 'n-reports', 'n-dash', 'n-cal', 'n-tools', 'n-dc', 'n-mes',
      ]);
      expect(view.tasks.map(t => t.id), `${roleId} tasks`).toEqual(['t-agent', 't-doc']);
      expect(view.calendar.map(c => c.id), `${roleId} calendar`).toEqual(['cal-dev']);

      for (const allowedView of ['approvals', 'assistant', 'document-center', 'development', 'reports', 'dashboard', 'calendar', 'business-tools', 'data-center', 'mes']) {
        expect(canReadTarget(roleActor, { view: allowedView }), `${roleId} canReadTarget(${allowedView})`).toBe(true);
      }
      expect(canReadTarget(roleActor, { view: 'unknown-injected-view' })).toBe(false);
    }

    // 最小权限账号：仅放行本人 approvals / cockpit，严格拦截未授权模块视图
    const minimal = actor([], 'minimal-member');
    expect(canReadTarget(minimal, { view: 'approvals' })).toBe(true);
    expect(canReadTarget(minimal, { view: 'cockpit' })).toBe(true);
    for (const restricted of ['assistant', 'document-center', 'development', 'reports', 'dashboard', 'calendar', 'business-tools', 'data-center', 'mes', 'unknown-route']) {
      expect(canReadTarget(minimal, { view: restricted }), `minimal denied ${restricted}`).toBe(false);
    }
    const minimalState = empty();
    minimalState.notifications = [
      { id: 'n-esc', recipientIds: ['minimal-member'], title: '审批提级上报', detail: '主管', at: context.now, readAt: null, category: 'general', target: { view: 'approvals', id: 'rev-1' } },
      { id: 'n-agent', recipientIds: ['minimal-member'], title: '无 ai:chat 的 Agent 通知', detail: '小竹', at: context.now, readAt: null, category: 'general', target: { view: 'assistant', id: 'task-1' } },
    ] as any;
    expect(projectState(minimalState, minimal, empty, 'owner').state.notifications.map(n => n.id)).toEqual(['n-esc']);
  });

  it('P0-3 fail-closes tasks, notifications, calendar, and task events targeting purged private emails even when denied.size === 0', () => {
    const state = empty();
    state.email = {
      accounts: [
        { id: 'acc-alice', kind: 'personal', ownerId: 'alice', address: 'alice@example.com' },
        { id: 'acc-bob', kind: 'personal', ownerId: 'bob', address: 'bob@example.com' },
      ],
      messages: [
        { id: 'msg-alice', accountId: 'acc-alice', subject: 'Alice 正常业务邮件' },
        // msg-bob-purged 已被 email.purge 从 messages 移除
      ],
      drafts: [],
      sends: [],
      templates: [],
    } as any;
    state.tasks = [
      { id: 't-alice', kind: 'email-follow-up', title: '跟进邮件：Alice 正常业务邮件', due: '2026-12-20', done: false, assigneeIds: ['alice'], target: { view: 'emails', id: 'msg-alice' } },
      { id: 't-bob-purged', kind: 'email-follow-up', title: '跟进邮件：Bob 机密回扣协议', due: '2026-12-20', done: false, assigneeIds: ['bob'], target: { view: 'emails', id: 'msg-bob-purged' } },
    ] as any;
    state.notifications = [
      { id: 'n-alice', recipientIds: ['alice'], title: 'Alice 邮件提醒', detail: '', at: context.now, readAt: null, target: { view: 'emails', id: 'msg-alice' } },
      { id: 'n-bob-purged', recipientIds: ['alice'], title: '已删邮件提醒：Bob 机密回扣协议', detail: 'vip@secret.example', at: context.now, readAt: null, target: { view: 'emails', id: 'msg-bob-purged' } },
    ] as any;
    state.calendar = [
      { id: 'c-alice', title: '邮件跟进 · Alice 正常业务邮件', date: '2026-12-20', time: '', note: 'Alice · 来源：client@ok.example', target: { view: 'emails', id: 'msg-alice' } },
      { id: 'c-bob-purged', title: '邮件跟进 · Bob 机密回扣协议', date: '2026-12-20', time: '', note: 'Bob · 私密底价备注 · 来源：vip@secret.example', target: { view: 'emails', id: 'msg-bob-purged' } },
    ] as any;
    state.events = [
      { id: 'ev-t-alice', entityType: 'task', entityId: 't-alice', actor: 'Alice', at: context.now, text: '调整事项 Alice', fileIds: [] },
      { id: 'ev-t-bob-purged', entityType: 'task', entityId: 't-bob-purged', actor: 'Bob', at: context.now, text: '调整事项 Bob 机密回扣协议', fileIds: [] },
    ];

    // 场景 1：Bob 个人邮箱仍在（denied.size > 0）
    const aliceView1 = projectState(state, actor(['emails:read'], 'alice'), empty, 'owner').state;
    expect(aliceView1.tasks.map(t => t.id)).toEqual(['t-alice']);
    expect(aliceView1.notifications.map(n => n.id)).toEqual(['n-alice']);
    expect(aliceView1.calendar.map(c => c.id)).toEqual(['c-alice']);
    expect(aliceView1.events.map(e => e.id)).toEqual(['ev-t-alice']);
    expect(JSON.stringify(aliceView1)).not.toContain('机密回扣协议');
    expect(JSON.stringify(aliceView1)).not.toContain('vip@secret.example');

    // 场景 2：Bob 邮箱也已不存在（denied.size === 0，原代码会整段跳过导致 Fail-Open 裸奔！）
    const noDeniedState = structuredClone(state);
    noDeniedState.email.accounts = [noDeniedState.email.accounts[0]];
    const aliceView2 = projectState(noDeniedState, actor(['emails:read'], 'alice'), empty, 'owner').state;
    expect(aliceView2.tasks.map(t => t.id)).toEqual(['t-alice']);
    expect(aliceView2.notifications.map(n => n.id)).toEqual(['n-alice']);
    expect(aliceView2.calendar.map(c => c.id)).toEqual(['c-alice']);
    expect(aliceView2.events.map(e => e.id)).toEqual(['ev-t-alice']);
    expect(JSON.stringify(aliceView2)).not.toContain('机密回扣协议');
    expect(JSON.stringify(aliceView2)).not.toContain('vip@secret.example');

    // 场景 3：即使全权限总经理（owner）同样不得通过残留日程/待办读到已 purge 的他人私密邮件
    const gmView = projectState(noDeniedState, actor(['*'], 'owner'), empty, 'owner').state;
    expect(gmView.tasks).toEqual([]);
    expect(gmView.calendar).toEqual([]);
    expect(gmView.events).toEqual([]);
    expect(JSON.stringify(gmView)).not.toContain('机密回扣协议');
  });

  it('Wave 61-Fix-A: reportSchedule events are hidden from plain admin without reports:admin', () => {
    const state = createMistState({ id: () => 'rs', now: '2026-12-10T00:00:00Z', actorName: 'owner' }, 'empty');
    state.reportSchedules = [
      { id: 'sched-alice', ownerId: 'alice', name: '周报', kind: 'overview', every: 'week', day: 1, recipients: ['alice@example.invalid'], enabled: true, createdAt: '2026-12-10T00:00:00Z' } as any,
      { id: 'sched-bob', ownerId: 'bob', name: '月报', kind: 'overview', every: 'month', day: 1, recipients: ['bob-secret@example.invalid'], enabled: true, createdAt: '2026-12-10T00:00:00Z' } as any,
    ];
    state.events = [
      { id: 'ev-a', entityType: 'reportSchedule', entityId: 'sched-alice', actor: 'alice', at: '2026-12-10T00:00:00Z', text: '发送至 alice@example.invalid', fileIds: [] },
      { id: 'ev-b', entityType: 'reportSchedule', entityId: 'sched-bob', actor: 'bob', at: '2026-12-10T00:00:00Z', text: '发送至 bob-secret@example.invalid', fileIds: [] },
    ];
    const empty = () => createMistState({ id: () => 'e', now: '2026-12-10T00:00:00Z', actorName: '' }, 'empty');
    const plainAdmin = { ...actor(['reports:read', 'users:admin'], 'alice'), roles: ['admin'] as any };
    const adminView = projectState(state, plainAdmin, empty, 'owner').state;
    expect(adminView.events.map(e => e.id)).toEqual(['ev-a']);
    expect(JSON.stringify(adminView)).not.toContain('bob-secret@example.invalid');
    const reportsAdmin = { ...actor(['reports:read', 'reports:admin'], 'alice'), roles: ['admin'] as any };
    const mgrView = projectState(state, reportsAdmin, empty, 'owner').state;
    expect(mgrView.events.map(e => e.id)).toEqual(['ev-a', 'ev-b']);
  });

  it('Wave 65-Fix-B P1-6: masks procurement prices in notes, RFQ fields, product events, and CNY/symbol text', () => {
    const state = empty();
    state.fulfillment.purchases = [
      {
        id: 'po-p16', code: 'CG-T-001', supplier: '示例毛纺厂', price: 88, currency: 'CNY', quantity: 1000, unit: '米', state: 'approved',
        note: '协商单价：¥85.5 → ¥88/米，暂定 1000 米，MOQ 500，30 天交货',
        fileIds: [],
        revisionHistory: [{
          revision: 1, submittedAt: context.now, requesterId: 'sales', reviewerIds: ['boss'], configVersions: {},
          snapshot: { orderId: 'o1', lineId: 'l1', kind: 'material', supplierId: 's1', supplier: '示例毛纺厂', description: '羊毛', quantity: 1000, unit: '米', price: 85.5, currency: 'CNY', due: '2026-12-30', terms: '', destination: '', note: '首版 85.5元/米 含税', fileIds: [] },
        }],
      } as any,
    ];
    state.rfqs = [
      {
        id: 'rfq-p16', code: 'RFQ-T-001', orderId: 'o1', lineId: 'l1', kind: 'material', domain: 'fabric', description: '斜纹布', quantity: 1000, unit: '米', currency: 'USD',
        due: '2026-12-30', destination: '仓库', deadline: '2026-12-20', supplierIds: ['s1'],
        note: '目标价 $12.50/yd，参考 ￥90/米',
        state: 'awarded', createdAt: context.now, actor: 'sales',
        quotes: [{ id: 'q1', supplierId: 's1', supplier: '示例毛纺厂', declined: false, declineReason: '', price: 11.8, currency: 'USD', moq: 500, promisedDue: '2026-12-28', terms: '', validUntil: '2026-12-25', note: '含运 11.8 美元/码', fileIds: [], at: context.now, actor: 'sales' }],
        award: { quoteId: 'q1', supplierId: 's1', supplier: '示例毛纺厂', reason: '较另一家低 2.4美元，单价 11.8元/米', flags: [], purchaseId: 'po-p16', purchaseCode: 'CG-T-001', at: context.now, actor: 'sales', price: 11.8, currency: 'USD' },
        changes: [{ kind: 'edit', note: '客户压价至 -$1.20，目标调整为 ¥ 80', at: context.now, actor: 'sales' }],
      } as any,
    ];
    state.events = [
      { id: 'ev-prod', entityType: 'product', entityId: 'prod-1', actor: 'sales', at: context.now, text: '更新供应来源 示例毛纺厂：85.5 元/米 · MOQ 500 · 15 天', fileIds: [] },
      { id: 'ev-prod-sym', entityType: 'product', entityId: 'prod-1', actor: 'sales', at: context.now, text: '登记供应来源 示例厂：￥88.0/米 · 美元报价 $12.3/yd', fileIds: [] },
    ];
    const before = structuredClone(state);
    const qcView = projectState(state, actor(['procurement:read', 'qc:read', 'products:read']), empty, 'owner').state;
    const qcPo: any = qcView.fulfillment.purchases[0];
    expect(qcPo.note).not.toMatch(/85\.5|88/);
    expect(qcPo.note).toContain('1000 米');
    expect(qcPo.note).toContain('MOQ 500');
    expect(qcPo.note).toContain('30 天');
    expect(qcPo.note).toContain('已隐藏');
    expect(qcPo.revisionHistory[0].snapshot.note).not.toContain('85.5');
    expect(qcPo.revisionHistory[0].snapshot.note).toContain('已隐藏');

    const qcRfq: any = qcView.rfqs![0];
    expect(qcRfq.note).not.toMatch(/12\.50|90/);
    expect(qcRfq.quotes[0].note).not.toContain('11.8');
    expect(qcRfq.award.reason).not.toMatch(/2\.4|11\.8/);
    expect(qcRfq.changes[0].note).not.toMatch(/1\.20|80/);
    for (const ev of qcView.events) {
      expect(ev.text).not.toMatch(/85\.5|88\.0|12\.3/);
      expect(ev.text).toContain('已隐藏');
    }
    expect(qcView.events[0].text).toContain('MOQ 500');
    expect(state).toEqual(before);

    // 无 suppliers:read 的 buyer：虽有 procurement:write 可看 PO 单价，但 product 供应来源报价事件必须脱敏。
    const buyerNoSupView = projectState(state, actor(['procurement:read', 'procurement:write', 'products:read']), empty, 'owner').state;
    expect(buyerNoSupView.fulfillment.purchases[0].note).toContain('¥85.5 → ¥88/米');
    expect(buyerNoSupView.events[0].text).not.toContain('85.5');
    expect(buyerNoSupView.events[0].text).toContain('已隐藏');

    // 持有 suppliers:read + procurement:write 的 buyer：完整保留 PO 单价与 product 供应来源报价事件。
    const buyerView = projectState(state, actor(['procurement:read', 'procurement:write', 'products:read', 'suppliers:read']), empty, 'owner').state;
    expect(buyerView.fulfillment.purchases[0].note).toContain('¥85.5 → ¥88/米');
    expect(buyerView.events[0].text).toContain('85.5 元/米');
  });

  it('Wave 65-Fix-B P2-7: masks supplier bankAccounts accountNo and strips swift when lacking invoices:write, vouchers:read, and vouchers:write', () => {
    const state = empty();
    state.market.suppliers = [{
      id: 'sup-bank', code: 'SUP-01', name: '示例供应商', type: '工厂', country: 'CN', address: '', capabilities: '', capacity: 0, capacityUnit: '', leadDays: 10,
      status: 'active', blockReason: '', createdAt: context.now, updatedAt: context.now, fileIds: [], note: '', contacts: [],
      bankAccounts: [
        { id: 'ba-long', currency: 'USD', accountName: '示例供应商', bankName: '示例银行', accountNo: '6222000011112222', swift: 'EXMPCHSH', verification: '电话核实', addedAt: context.now, addedBy: '财务', state: 'active' },
        { id: 'ba-short', currency: 'CNY', accountName: '示例供应商', bankName: '示例银行', accountNo: '1234', swift: 'EXMPCHBJ', verification: '回签确认', addedAt: context.now, addedBy: '财务', state: 'active' },
      ],
    }] as any;
    const before = structuredClone(state);

    for (const scopes of [['suppliers:read'], ['suppliers:read', 'invoices:read'], ['suppliers:read', 'procurement:write']]) {
      const view = projectState(state, actor(scopes), empty, 'owner').state;
      const accounts = view.market.suppliers[0].bankAccounts!;
      expect(accounts[0].accountNo).toBe('****2222');
      expect(accounts[0].swift).toBeUndefined();
      expect('swift' in accounts[0]).toBe(false);
      expect(accounts[1].accountNo).toBe('****');
      expect('swift' in accounts[1]).toBe(false);
    }
    expect(state).toEqual(before);

    for (const scope of ['invoices:write', 'vouchers:read', 'vouchers:write']) {
      const view = projectState(state, actor(['suppliers:read', scope]), empty, 'owner').state;
      expect(view.market.suppliers[0].bankAccounts![0]).toMatchObject({ accountNo: '6222000011112222', swift: 'EXMPCHSH' });
    }
  });

  it('Wave 65-Fix-B P2-13: canReadFile accepts and forwards reportWorkspaceId cleanly', () => {
    const state = empty();
    state.files = [{ id: 'f-prod', name: 'spec.pdf', mimeType: 'application/pdf', size: 10, storageKey: 'k/spec', createdAt: context.now }];
    state.market.products = [{ id: 'p-1', fileIds: ['f-prod'] } as any];
    expect(canReadFile(state, actor(['products:read']), 'f-prod', empty, 'owner', undefined, undefined, 'ws-report-1')).toBe(true);
    expect(canReadFile(state, actor(['orders:read']), 'f-prod', empty, 'owner', undefined, undefined, 'ws-report-1')).toBe(false);
  });

  it('W74-Fix-B: masks procurement and RFQ agentProposals.command.payload without mutating persisted state', () => {
    const state = empty();
    state.agentProposals = [
      {
        id: 'prop-rfq',
        ownerId: 'qc-reader',
        owner: '质检员',
        createdAt: context.now,
        state: 'pending',
        command: { type: 'rfq.quote', payload: { id: 'rfq-1', supplierId: 'sup-1', price: 88.5, currency: 'CNY', note: '报价 ¥88.5/米' } },
        summary: ['登记询价报价 ¥88.5/米'],
      },
      {
        id: 'prop-po',
        ownerId: 'qc-reader',
        owner: '质检员',
        createdAt: context.now,
        state: 'pending',
        command: { type: 'fulfillment.procurement.save', payload: { supplierId: 'sup-1', lines: [{ sku: 'A', price: 120 }], note: '单价 120 元/件' } },
        summary: ['保存采购单 单价 120 元/件'],
      },
      {
        id: 'prop-ret',
        ownerId: 'qc-reader',
        owner: '质检员',
        createdAt: context.now,
        state: 'pending',
        command: { type: 'fulfillment.procurement.return', payload: { receiptId: 'rc-1', quantity: 3, disposition: 'noReplace', freight: 80, deduction: 120, price: 40, freightBy: 'supplier' } },
        summary: ['采购退货 RT-1'],
      },
    ] as any;
    const before = structuredClone(state.agentProposals);

    const masked = projectState(state, actor(['procurement:read', 'qc:read'], 'qc-reader'), empty, 'owner').state.agentProposals!;
    expect(masked[0].command.payload).toEqual({ id: 'rfq-1', currency: 'CNY', note: '报价 已隐藏' });
    const maskedWithSup = projectState(state, actor(['procurement:read', 'qc:read', 'suppliers:read'], 'qc-reader'), empty, 'owner').state.agentProposals!;
    expect(maskedWithSup[0].command.payload).toEqual({ id: 'rfq-1', supplierId: 'sup-1', currency: 'CNY', note: '报价 已隐藏' });
    expect(masked[0].summary).toEqual(['登记询价报价 已隐藏']);
    expect(masked[1].command.payload).toEqual({ lines: [{ sku: 'A' }], note: '已隐藏' });
    expect(maskedWithSup[1].command.payload).toEqual({ supplierId: 'sup-1', lines: [{ sku: 'A' }], note: '已隐藏' });
    expect(masked[1].summary).toEqual(['保存采购单 已隐藏']);
    expect(masked[2].command.payload).toEqual({ receiptId: 'rc-1', quantity: 3, disposition: 'noReplace', freightBy: 'supplier' });
    expect(state.agentProposals).toEqual(before);

    const buyer = projectState(state, actor(['procurement:read', 'procurement:write'], 'qc-reader'), empty, 'owner').state.agentProposals!;
    expect(buyer[0].command.payload).toMatchObject({ price: 88.5, note: '报价 ¥88.5/米' });
    expect(buyer[1].command.payload).toMatchObject({ lines: [{ sku: 'A', price: 120 }] });
    expect(buyer[2].command.payload).toMatchObject({ freight: 80, deduction: 120, price: 40 });
  });

  it('W83-Fix-A P1#1: aligns payables.requests payee masking with supplier bankAccounts gate without breaking finance viewers', () => {
    const state = empty();
    state.payables = {
      bills: [],
      payments: [],
      allocations: [],
      plans: [],
      reversals: [],
      settlements: [],
      deductions: [],
      prepaymentMoves: [],
      requests: [{
        id: 'pr-access-1',
        code: 'PR-1',
        purpose: 'prepayment',
        supplierId: 'sup-1',
        supplier: '示例供应商',
        currency: 'USD',
        amount: 500,
        lines: [],
        payee: {
          accountId: 'ba-1',
          accountName: '示例供应商',
          bankName: '示例银行',
          accountNo: '6222000011112222',
          swift: 'EXMPCHSH',
          addedAt: context.now,
        },
        reason: 'deposit',
        fileIds: [],
        requesterId: 'u-1',
        requester: 'buyer',
        submittedAt: context.now,
        reviewerIds: ['u-2'],
        snapshot: [
          { label: '收款账户', value: '示例供应商 · 示例银行 · 6222000011112222 · SWIFT EXMPCHSH（30 天内新增或变更）' },
        ],
        state: 'approved',
        paymentHistory: [],
      }],
    };
    // Finance viewers with vouchers:read/write or invoices:write still see full payee account details for payment execution.
    for (const scopes of [['invoices:read', 'vouchers:read'], ['invoices:read', 'vouchers:read', 'vouchers:write']]) {
      const view = projectState(state, actor(scopes), empty, 'owner').state;
      expect(view.payables?.requests?.[0].payee).toMatchObject({ accountNo: '6222000011112222', swift: 'EXMPCHSH' });
    }
    // Original state remains untouched.
    expect(state.payables.requests![0].payee!.accountNo).toBe('6222000011112222');

    // Direct unit coverage for exported maskSupplierPayeeSnapshot (defense-in-depth helper aligned with supplier bankAccounts gate).
    expect(maskSupplierPayeeSnapshot('Mock Vendor · Mock Bank · 1234 · swift icbkcnbj', { accountNo: '1234', swift: 'ICBKCNBJ' })).toBe('Mock Vendor · Mock Bank · ****');
    expect(maskSupplierPayeeSnapshot('Mock Vendor · Mock Bank · ****', { accountNo: '****' })).toBe('Mock Vendor · Mock Bank · ****');
    expect(maskSupplierPayeeSnapshot('Mock Vendor · Mock Bank · 6222 0210 12 34 · SWIFT ICBKCNBJ（提示）', { accountNo: '6222 0210 12 34', swift: 'ICBKCNBJ' })).toBe('Mock Vendor · Mock Bank · ****1234（提示）');
    expect(maskSupplierPayeeSnapshot('美克 · 美家纺织 · 中国银行 · 6222000011112222')).toBe('美克 · 美家纺织 · 中国银行 · ****2222');
    expect(maskSupplierPayeeSnapshot('No.123456 Mill · BOC · 123456', { accountNo: '123456' })).toBe('No.123456 Mill · BOC · ****3456');
  });

  it('W88-Fix-E P1-1: masks H2 procurement purchase/RFQ free-text price fields, prepaid and expanded input keys', () => {
    const state = empty();
    state.fulfillment.purchases = [{
      id: 'po-w88',
      code: 'PO-2026-001',
      orderId: 'o-1',
      lineId: 'l-1',
      kind: 'material',
      domain: 'fabric',
      supplierId: 'sup-1',
      supplier: '示例供应商',
      description: '面料',
      quantity: 100,
      unit: '米',
      price: 3.5,
      currency: 'USD',
      due: '2026-12-30',
      terms: '定金 USD 350，尾款 €120',
      destination: '仓库',
      note: '参考 £50/卷，单号 PO-123，日期 2026-12-19',
      state: 'cancelled',
      fileIds: [],
      requesterId: 'u-1',
      createdBy: 'buyer',
      createdAt: context.now,
      reviewerIds: [],
      configVersions: {},
      received: 0,
      cancellation: { at: context.now, actor: 'buyer', reason: '取消原因：已谈定 CNY 12.0/米，需退预付', prepaid: 5000 },
      transferredTo: { purchaseId: 'po-2', purchaseCode: 'PO-2026-002', supplierId: 'sup-2', supplier: '乙厂', reason: '转单价格 EUR 100', at: context.now, actor: 'buyer' },
      transferredFrom: { purchaseId: 'po-0', purchaseCode: 'PO-2026-000', supplierId: 'sup-0', supplier: '甲厂', reason: '原单报价 GBP 50' },
      dueChanges: [{ from: '2026-12-20', to: '2026-12-30', reason: '交期顺延补偿 USD 3.5/米', at: context.now, actor: 'buyer' }],
      revisionHistory: [{
        revision: 1,
        submittedAt: context.now,
        requesterId: 'u-1',
        reviewerIds: [],
        configVersions: {},
        snapshot: {
          orderId: 'o-1', lineId: 'l-1', kind: 'material', supplierId: 'sup-1', supplier: '示例供应商',
          description: '面料', quantity: 100, unit: '米', price: 3.5, currency: 'USD', due: '2026-12-30',
          terms: '预付 USD 350', destination: '仓库', note: '历史备注 CNY 12.0', fileIds: [],
        },
      }],
      documents: [{
        id: 'doc-w88', purchaseId: 'po-w88', revision: 1, fileId: 'f-doc', fileName: 'PO.pdf', sha256: '', bytes: 1,
        snapshotFingerprint: 'fp', generatedAt: context.now, generatedBy: 'buyer',
        snapshot: {
          purchaseId: 'po-w88', code: 'PO-2026-001', revision: 1, templateVersion: 1, date: '2026-12-19',
          issuer: { legalName: 'Co', englishName: 'Co', address: '', englishAddress: '', phone: '', email: '', taxId: '' },
          supplier: { name: '示例供应商', address: '' }, orderCode: 'SO-2026', style: 'S1',
          contract: {
            orderId: 'o-1', lineId: 'l-1', kind: 'material', supplierId: 'sup-1', supplier: '示例供应商',
            description: '面料', quantity: 100, unit: '米', price: 3.5, currency: 'USD', due: '2026-12-30',
            terms: '定金 EUR 100', destination: '仓库', note: '合同备注 GBP 50', fileIds: [],
          },
          total: '350.00',
          lines: [{ purchaseId: 'po-w88', code: 'PO-2026-001', orderCode: 'SO-2026', style: 'S1', description: '面料', quantity: 100, unit: '米', price: 3.5, amount: '350.00', note: '行备注 USD 3.5' }],
          generatedAt: context.now, generatedBy: 'buyer', generatedById: 'u-1',
        },
      }],
    }] as any;
    state.rfqs = [{
      id: 'rfq-w88', code: 'RFQ-26-009', orderId: 'o-1', lineId: 'l-1', kind: 'material', domain: 'fabric',
      description: '面料', quantity: 100, unit: '米', currency: 'USD', due: '2026-12-30', destination: '仓库',
      deadline: '2026-12-20', supplierIds: ['sup-1'], note: '', state: 'cancelled', createdAt: context.now, actor: 'buyer',
      cancelled: { reason: '目标价 USD 3.5 无法达成，SO-2026 暂停', at: context.now, actor: 'buyer' },
      quotes: [{
        id: 'q-w88', supplierId: 'sup-1', supplier: '示例供应商', declined: true,
        declineReason: '低于成本 EUR 100，无法承接', price: 4.5, currency: 'USD', moq: 500,
        promisedDue: '2026-12-28', terms: '预付 CNY 12.0，MOQ 500', validUntil: '2026-12-25', note: '备注 GBP 50', fileIds: [], at: context.now, actor: 'buyer',
      }],
    }] as any;
    const before = structuredClone(state);

    const qcView = projectState(state, actor(['procurement:read', 'qc:read'], 'qc-w88'), empty, 'owner').state;
    const po = qcView.fulfillment.purchases[0];
    expect(po.price).toBe(0);
    expect(po.terms).toBe('定金 已隐藏，尾款 已隐藏');
    expect(po.note).toBe('参考 已隐藏，单号 PO-123，日期 2026-12-19');
    expect(po.cancellation).toMatchObject({ prepaid: 0, reason: '取消原因：已谈定 已隐藏，需退预付' });
    expect(po.transferredTo?.reason).toBe('转单价格 已隐藏');
    expect(po.transferredFrom?.reason).toBe('原单报价 已隐藏');
    expect(po.dueChanges?.[0].reason).toBe('交期顺延补偿 已隐藏');
    expect(po.revisionHistory?.[0].snapshot.terms).toBe('预付 已隐藏');
    expect(po.revisionHistory?.[0].snapshot.note).toBe('历史备注 已隐藏');
    expect(po.documents?.[0].snapshot.contract.terms).toBe('定金 已隐藏');
    expect(po.documents?.[0].snapshot.contract.note).toBe('合同备注 已隐藏');
    expect(po.documents?.[0].snapshot.lines?.[0].note).toBe('行备注 已隐藏');

    const rfq = qcView.rfqs![0];
    expect(rfq.cancelled?.reason).toBe('目标价 已隐藏 无法达成，SO-2026 暂停');
    expect(rfq.quotes[0].declineReason).toBe('低于成本 已隐藏，无法承接');
    expect(rfq.quotes[0].terms).toBe('预付 已隐藏，MOQ 500');
    expect(rfq.quotes[0].note).toBe('备注 已隐藏');
    expect(state).toEqual(before);

    const buyerView = projectState(state, actor(['procurement:read', 'procurement:write'], 'buyer-w88'), empty, 'owner').state;
    expect(buyerView.fulfillment.purchases[0].cancellation?.prepaid).toBe(5000);
    expect(buyerView.fulfillment.purchases[0].terms).toBe('定金 USD 350，尾款 €120');
    expect(buyerView.rfqs![0].quotes[0].declineReason).toBe('低于成本 EUR 100，无法承接');

    expect(maskProcurementPriceInput('fulfillment.procurement.save', {
      supplierId: 'sup-1', price: 12, unitPrice: 12, targetPrice: 10, prepaid: 500, amount: 1200, total: 1200, quantity: 100,
    })).toEqual({ supplierId: 'sup-1', quantity: 100 });
    expect(maskProcurementPriceInput('fulfillment.procurement.return', {
      receiptId: 'rc-1', freight: 80, deduction: 50, prepaid: 100, quantity: 2,
    })).toEqual({ receiptId: 'rc-1', quantity: 2 });
    expect(maskProcurementPriceInput('orders.save', { amount: 1000, total: 1000, prepaid: 200 })).toEqual({ amount: 1000, total: 1000, prepaid: 200 });
  });

  it('W88-Fix-E P1-2: masks market.supplier.bank.* agentProposals payload and summary when supplier bank access is denied', () => {
    const state = empty();
    state.agentProposals = [
      {
        id: 'prop-bank-save',
        ownerId: 'buyer-1',
        owner: '采购',
        createdAt: context.now,
        state: 'pending',
        command: {
          type: 'market.supplier.bank.save',
          payload: {
            supplierId: 'sup-1',
            currency: 'USD',
            accountName: 'Mock Supplier',
            bankName: 'Mock Bank',
            accountNo: '6222 0210 1234 5678',
            swift: 'MOCKUS33',
            verification: '已电话核实',
          },
        },
        summary: ['登记收款账户 Mock Bank · 6222 0210 1234 5678 · SWIFT MOCKUS33'],
      },
      {
        id: 'prop-bank-disable',
        ownerId: 'buyer-1',
        owner: '采购',
        createdAt: context.now,
        state: 'pending',
        command: {
          type: 'market.supplier.bank.disable',
          payload: { supplierId: 'sup-1', accountId: 'ba-1', reason: '销户' },
        },
        summary: ['停用收款账户 6222021012345678'],
      },
    ] as any;
    const before = structuredClone(state.agentProposals);

    const masked = projectState(state, actor(['suppliers:read', 'procurement:write'], 'buyer-1'), empty, 'owner').state.agentProposals!;
    expect(masked[0].command.payload).toMatchObject({ accountNo: '****5678' });
    expect('swift' in (masked[0].command.payload as Record<string, unknown>)).toBe(false);
    expect(masked[0].summary[0]).not.toContain('6222');
    expect(masked[0].summary[0]).not.toContain('MOCKUS33');
    expect(masked[0].summary[0]).toContain('****5678');
    expect(masked[1].summary[0]).toBe('停用收款账户 ****5678');
    expect(state.agentProposals).toEqual(before);

    // Idempotency: re-projecting masked state keeps the exact same masked values.
    const twiceState = { ...empty(), agentProposals: structuredClone(masked) };
    const twice = projectState(twiceState, actor(['suppliers:read', 'procurement:write'], 'buyer-1'), empty, 'owner').state.agentProposals!;
    expect(twice).toEqual(masked);

    // Finance viewers still see full accountNo and swift.
    const finance = projectState(state, actor(['suppliers:read', 'invoices:write'], 'buyer-1'), empty, 'owner').state.agentProposals!;
    expect(finance[0].command.payload).toMatchObject({ accountNo: '6222 0210 1234 5678', swift: 'MOCKUS33' });
    expect(finance[0].summary[0]).toContain('6222 0210 1234 5678');
  });

  it('W88-Fix-E P2-2: hardens currency text regex, no-dot payee snapshot masking, and payable.bill.* proposal summaries', () => {
    expect(maskProcurementPriceText('USD 3.5 / CNY 12.0 / EUR 100 / GBP 50 / €45.5/件 / £120')).toBe('已隐藏 / 已隐藏 / 已隐藏 / 已隐藏 / 已隐藏 / 已隐藏');
    expect(maskProcurementPriceText('单价 USD 3.5 → USD 4.2/米')).toBe('已隐藏');
    expect(maskProcurementPriceText('PO-123 SO-2026 MOQ 500 AQL 2.5 2026-12-19 CG-F-2612-001')).toBe('PO-123 SO-2026 MOQ 500 AQL 2.5 2026-12-19 CG-F-2612-001');

    expect(maskSupplierPayeeSnapshot('6222021012345678')).toBe('****5678');
    expect(maskSupplierPayeeSnapshot('工商银行 6222 0210 1234 5678')).toBe('工商银行 ****5678');
    expect(maskSupplierPayeeSnapshot('工商银行 6222-0210-1234-5678（提示）')).toBe('工商银行 ****5678（提示）');
    expect(maskSupplierPayeeSnapshot('PO-2026-001 SO-2026-001 2026-12-19 No. 12345')).toBe('PO-2026-001 SO-2026-001 2026-12-19 No. 12345');

    const state = empty();
    state.agentProposals = [
      {
        id: 'prop-bill-tax',
        ownerId: 'fin-1',
        owner: '财务',
        createdAt: context.now,
        state: 'pending',
        command: {
          type: 'payable.bill.register',
          payload: { supplierId: 's-1', invoiceNo: '0451009', amount: 113000, taxAmount: 13000, taxRate: '13%', lines: [] },
        },
        summary: [
          '登记专票 0451009 · 价税合计 113000 CNY · 税额 13000.00 CNY · 税率 13%',
          '不含税 100000 元，13% 专票',
        ],
      },
    ] as any;
    const before = structuredClone(state.agentProposals);

    const noTax = projectState(state, actor(['invoices:read', 'vouchers:read'], 'fin-1'), empty, 'owner').state.agentProposals!;
    expect(noTax[0].summary).toEqual([
      '登记专票 0451009 · 价税合计 113000 CNY · 已隐藏 · 已隐藏',
      '已隐藏，已隐藏',
    ]);
    expect(noTax[0].command.payload).toEqual({ invoiceNo: '0451009', amount: 113000, lines: [] });
    const noTaxWithSup = projectState(state, actor(['invoices:read', 'vouchers:read', 'suppliers:read'], 'fin-1'), empty, 'owner').state.agentProposals!;
    expect(noTaxWithSup[0].command.payload).toEqual({ supplierId: 's-1', invoiceNo: '0451009', amount: 113000, lines: [] });
    expect(state.agentProposals).toEqual(before);

    const withTax = projectState(state, actor(['invoices:read', 'vouchers:read', 'sensitive:tax_base'], 'fin-1'), empty, 'owner').state.agentProposals!;
    expect(withTax[0].summary[0]).toContain('税额 13000.00 CNY');
    expect(withTax[0].summary[1]).toContain('不含税 100000 元');
  });

  it('W88-Fix-E red-team regressions: linear ReDoS safety, CAD/punctuation/locale/VAT edges, IBAN/timestamp/no-dot SWIFT, returns/transfers, deep bank & adjacent proposals', () => {
    // 1. ReDoS linear-time regression (20k inputs must finish well under 100ms).
    const redosInputs = [
      '单价 USD' + ' '.repeat(20_000) + 'x',
      '1'.repeat(20_000) + 'x',
      '税额' + ' '.repeat(20_000) + 'x',
      '税率' + ' '.repeat(20_000) + 'x',
    ];
    for (const input of redosInputs) {
      const t0 = performance.now();
      maskProcurementPriceText(input);
      maskTaxBaseInput('payable.bill.register', { note: input });
      maskSupplierPayeeSnapshot(input);
      expect(performance.now() - t0).toBeLessThan(100);
    }

    // 2. Procurement price regex boundaries: CAD pattern making, punctuation, lowercase, Chinese currencies, USD:-100.
    expect(maskProcurementPriceText('确认 CAD 2 版')).toBe('确认 CAD 2 版');
    expect(maskProcurementPriceText('CAD$ 3.5 / CAD 3.5/pcs')).toBe('已隐藏 / 已隐藏');
    expect(maskProcurementPriceText('(USD 3.5/pcs),交期2026-12-30')).toBe('(已隐藏),交期2026-12-30');
    expect(maskProcurementPriceText('usd 3.5 / eur 100 / gbp 50 / USD:-100 / USD: -100')).toBe('已隐藏 / 已隐藏 / 已隐藏 / 已隐藏 / 已隐藏');
    expect(maskProcurementPriceText('人民币 120 / 美金 3.5 / 欧元 100 / 英镑 50 / 港币 80')).toBe('已隐藏 / 已隐藏 / 已隐藏 / 已隐藏 / 已隐藏');
    expect(maskProcurementPriceText('try 3 samples / EUR-01')).toBe('try 3 samples / EUR-01');

    // 3. No-dot payee snapshot: SWIFT without dot, IBAN, AC-code, short numbers not merged, timestamp preserved, idempotent.
    expect(maskSupplierPayeeSnapshot('Mock Bank SWIFT MOCKUS33')).toBe('Mock Bank SWIFT 已隐藏');
    expect(maskSupplierPayeeSnapshot('IBAN DE89370400440532013000')).toBe('IBAN ****3000');
    expect(maskSupplierPayeeSnapshot('IBAN DE89 3704 0044 0532 0130 00 2026-12-19')).toBe('IBAN ****3000 2026-12-19');
    expect(maskSupplierPayeeSnapshot('Account AC-6222021012345678')).toBe('Account ****5678');
    expect(maskSupplierPayeeSnapshot('数量 100 200 件')).toBe('数量 100 200 件');
    const accountWithDate = '登记账户 6222 0210 1234 5678 2026-12-19';
    const maskedOnce = maskSupplierPayeeSnapshot(accountWithDate);
    expect(maskedOnce).toBe('登记账户 ****5678 2026-12-19');
    expect(maskSupplierPayeeSnapshot(maskedOnce)).toBe(maskedOnce);
    const accountWithTs = '登记账户 6222021012345678 2026-12-19 14:30:00';
    expect(maskSupplierPayeeSnapshot(accountWithTs)).toBe('登记账户 ****5678 2026-12-19 14:30:00');

    // 4. Tax base text & payable.bill.* payload strings: English VAT/tax, postfix %, 进项税, prefix currency; protects 价税合计 & invoiceNo.
    const billMasked = maskTaxBaseInput('payable.bill.register', {
      invoiceNo: '0451009',
      amount: 113000,
      note: '价税合计 113000 CNY；进项税 USD 1,300；专票 13%；增值税 13%；VAT 13%；tax rate: 13%；tax amount: CNY 13000；syntax 10',
    });
    expect(billMasked).toEqual({
      invoiceNo: '0451009',
      amount: 113000,
      note: '价税合计 113000 CNY；已隐藏；已隐藏；已隐藏；已隐藏；已隐藏；已隐藏；syntax 10',
    });

    // 5. H2 masks fulfillment.receipts[].returns[] and purchases[].warehouseTransfers[].evidence; deep bank proposal & adjacent commands.
    const state = empty();
    state.fulfillment.purchases = [{
      id: 'po-wt', code: 'PO-1', orderId: 'o-1', lineId: 'l-1', kind: 'material', domain: 'fabric',
      supplierId: 'sup-1', supplier: '甲厂', description: '布', quantity: 10, unit: '米', price: 10, currency: 'USD',
      due: '2026-12-30', terms: '', destination: '仓库', note: '', state: 'approved', fileIds: [],
      requesterId: 'u-1', createdBy: 'buyer', createdAt: context.now, reviewerIds: [], configVersions: {}, received: 10,
      warehouseTransfers: [{ id: 'wt-1', warehouseId: 'wh-1', quantity: 10, evidence: '运费 USD 25', at: context.now, actor: 'buyer' }],
    }] as any;
    state.fulfillment.receipts = [{
      id: 'rc-1', purchaseId: 'po-wt', quantity: 8, rejected: 2, destination: 'warehouse', location: 'A1',
      date: '2026-12-19', evidence: 'ok', fileIds: [], actor: 'buyer', createdAt: context.now,
      returns: [{
        id: 'ret-1', quantity: 2, disposition: 'noReplace', date: '2026-12-19', evidence: '扣款 CNY 200',
        freight: 50, deduction: 200, actor: 'buyer', at: context.now,
        reversed: { at: context.now, actor: 'buyer', reason: '冲回运费 EUR 50' },
      }],
    }] as any;
    state.agentProposals = [
      {
        id: 'p-bank-deep', ownerId: 'buyer-1', owner: '采购', createdAt: context.now, state: 'pending',
        command: {
          type: 'market.supplier.bank.save',
          payload: {
            supplierId: 'sup-1', accountNo: 'DE89370400440532013000', swift: 'MOCKDEFF',
            verification: '核对 DE89370400440532013000 / SWIFT MOCKDEFF',
            nested: { accountNo: '6222021012345678', swift: 'MOCKUS33', reason: '参考 6222021012345678' },
          },
        },
        summary: ['登记 DE89370400440532013000 · SWIFT MOCKDEFF'],
      },
      {
        id: 'p-pay-req', ownerId: 'buyer-1', owner: '采购', createdAt: context.now, state: 'pending',
        command: { type: 'payable.request.submit', payload: { amount: 500 } },
        summary: ['申请付款至 6222 0210 1234 5678 · SWIFT MOCKUS33'],
      },
      {
        id: 'p-fin-acct', ownerId: 'buyer-1', owner: '采购', createdAt: context.now, state: 'pending',
        command: { type: 'finance.account.save', payload: { name: 'USD户', accountNo: '6222021012345678', swift: 'MOCKUS33' } },
        summary: ['保存公司账户 6222021012345678'],
      },
    ] as any;
    const before = structuredClone(state);
    const qcView = projectState(state, actor(['procurement:read', 'qc:read', 'suppliers:read'], 'buyer-1'), empty, 'owner').state;
    expect(qcView.fulfillment.purchases[0].warehouseTransfers?.[0].evidence).toBe('运费 已隐藏');
    const maskedRet = qcView.fulfillment.receipts[0].returns![0];
    expect(maskedRet.freight).toBeUndefined();
    expect(maskedRet.deduction).toBeUndefined();
    expect(maskedRet.evidence).toBe('扣款 已隐藏');
    expect(maskedRet.reversed?.reason).toBe('冲回运费 已隐藏');

    const props = qcView.agentProposals!;
    expect((props[0].command.payload as any).accountNo).toBe('****3000');
    expect('swift' in (props[0].command.payload as any)).toBe(false);
    expect((props[0].command.payload as any).verification).toBe('核对 ****3000 / SWIFT 已隐藏');
    expect((props[0].command.payload as any).nested).toEqual({ accountNo: '****5678', reason: '参考 ****5678' });
    expect(props[1].summary[0]).toBe('申请付款至 ****5678');
    expect(props[2].command.payload).toEqual({ name: 'USD户', accountNo: '****5678' });
    expect(props[2].summary[0]).toBe('保存公司账户 ****5678');
    expect(state).toEqual(before);
  });

  it('W88-Fix-E R2: eliminates 50k whitespace ReDoS in bank/payee helpers, covers non-4-digit & hyphen IBAN, and protects VAT/TAX invoice numbers', () => {
    // 1. 50k whitespace stress tests for maskSupplierBankSummary (via payable.request proposal) & maskSupplierPayeeSnapshot.
    const ws50k = ' '.repeat(50_000);
    const stressInputs = [
      ws50k + '· SWIFT MOCKUS33',
      ws50k + 'MOCKUS33',
      ws50k + 'x',
      '('.repeat(50_000) + 'x',
      '（'.repeat(50_000) + 'x',
      'A · ' + ws50k + 'SWIFT MOCKUS33',
      '123 '.repeat(12_500) + 'x',
    ];
    for (const input of stressInputs) {
      const t0 = performance.now();
      maskSupplierPayeeSnapshot(input, { swift: 'MOCKUS33' });
      expect(performance.now() - t0).toBeLessThan(100);
    }
    const bankStressState = empty();
    bankStressState.agentProposals = [{
      id: 'p-stress', ownerId: 'buyer-1', owner: '采购', createdAt: context.now, state: 'pending',
      command: { type: 'market.supplier.bank.save', payload: { supplierId: 'sup-1', accountNo: '6222021012345678', swift: 'MOCKUS33', verification: ws50k + '· MOCKUS33' } },
      summary: [ws50k + '· SWIFT MOCKUS33', ws50k + '· MOCKUS33'],
    }] as any;
    const tBank = performance.now();
    const stressed = projectState(bankStressState, actor(['suppliers:read'], 'buyer-1'), empty, 'owner').state.agentProposals![0];
    expect(performance.now() - tBank).toBeLessThan(100);
    expect(stressed.summary[0]).not.toContain('MOCKUS33');

    // 2. Non-4-digit grouped accounts, hyphen IBAN, lowercase ac-/Acct-, idempotency & date safety.
    const r2Cases: Array<[string, string]> = [
      ['DE89-3704-0044-0532-0130-00', '****3000'],
      ['DE89-3704-0044-0532-0130-00 2026-12-19', '****3000 2026-12-19'],
      ['ac-6222021012345678', '****5678'],
      ['Acct-6222021012345678', '****5678'],
      ['HSBC 123-456789-001', 'HSBC ****9001'],
      ['012-345-678-901', '****8901'],
      ['6222-021012-345678', '****5678'],
      ['6222 0210 1234 56789', '****6789'],
      ['6222 0210 1234 56789 2026-12-19', '****6789 2026-12-19'],
      ['100 200', '100 200'],
      ['2026-12-19 14:30:00', '2026-12-19 14:30:00'],
    ];
    for (const [input, expected] of r2Cases) {
      const once = maskSupplierPayeeSnapshot(input);
      expect(once).toBe(expected);
      expect(maskSupplierPayeeSnapshot(once)).toBe(once);
    }

    // 3. Protect VAT-2026-001 / TAX-2026-001 / VAT123456 & invoiceNo while still masking VAT/tax base terms.
    const vatProtected = maskTaxBaseInput('payable.bill.register', {
      invoiceNo: 'VAT 13000',
      note: 'VAT-2026-001 TAX-2026-001 VAT123456；VAT 13%；tax rate 13%；VAT: 13,000；input tax USD 500',
    });
    expect(vatProtected).toEqual({
      invoiceNo: 'VAT 13000',
      note: 'VAT-2026-001 TAX-2026-001 VAT123456；已隐藏；已隐藏；已隐藏；已隐藏',
    });
  });

  it('Wave 151 Pack A P1-5: masks market product costs, supplier source prices, and quotation costing/approval details by RBAC without mutating source state', () => {
    const state = empty();
    state.files = [
      { ...file('quote-pub-file', 'owner'), sha256: 'a'.repeat(64) },
      { ...file('cost-secret-file', 'owner'), sha256: 'b'.repeat(64) },
      { ...file('trim-terms-file', 'owner'), sha256: 'c'.repeat(64) },
    ];
    state.market.suppliers = [{ id: 'sup-1', code: 'S1', name: '秘密工厂' } as any];
    state.market.products = [{
      id: 'prod-1',
      sku: 'SKU-SEC-1',
      name: '羊毛面料',
      category: 'trimming',
      status: 'active',
      season: 'AW26',
      supplierId: 'sup-1',
      supplierCode: 'SC-1',
      composition: '羊毛',
      specification: '',
      color: '黑',
      unit: '米',
      cost: '42.50',
      currency: 'CNY',
      sourceDevId: '',
      sourceVersionId: '',
      fileIds: [],
      note: '',
      createdAt: context.now,
      updatedAt: context.now,
      sources: [{
        supplierId: 'sup-1',
        supplierCode: 'SC-1',
        price: '38.00',
        currency: 'CNY',
        moq: '200',
        leadDays: 15,
        note: '协商价 ¥38.00/米',
        updatedAt: context.now,
        updatedBy: 'sales',
        quoteTerms: { date: '2026-11-01', unit: '米', moqUnit: '米', conditions: '底价说明 38 元', fileIds: ['trim-terms-file'] },
      }],
      priceHistory: [
        { supplierId: 'sup-1', from: '', to: '35.00 CNY / 米', currency: 'CNY', at: context.now, actor: 'sales', note: '首报 35元/米', newTerms: { date: '2026-10-01', unit: '米', fileIds: ['trim-terms-file'] } },
        { supplierId: 'sup-1', from: '35.00 CNY / 米', to: '38.00 CNY / 米', currency: 'CNY', at: context.now, actor: 'sales', note: '涨至 ¥38.00/米', previousTerms: { date: '2026-10-01', unit: '米', fileIds: ['trim-terms-file'] }, newTerms: { date: '2026-11-01', unit: '米', fileIds: ['trim-terms-file'] } },
      ],
    } as any];
    state.events = [
      { id: 'ev-prod-1', entityType: 'product', entityId: 'prod-1', actor: 'sales', at: context.now, text: '更新供应来源 秘密工厂：38.00 CNY/米 · MOQ 200', fileIds: [] },
    ];
    state.market.quotations = [{
      id: 'qt-1',
      code: 'QT-26-001',
      customerId: 'c1',
      currency: 'USD',
      season: 'AW26',
      validUntil: '2026-12-31',
      deliveryTerms: 'FOB',
      paymentTerms: 'T/T',
      status: 'Draft',
      total: '100.00',
      deliveryEvidence: '',
      responseEvidence: '',
      requiresApproval: true,
      convertedOrderId: null,
      fileIds: ['quote-pub-file'],
      note: '',
      createdAt: context.now,
      updatedAt: context.now,
      lines: [{ id: 'ql-1', productId: 'prod-1', sourceDevId: '', sourceVersionId: '', name: '羊毛面料', style: 'SKU-SEC-1', specification: '', qty: '10', unit: '米', price: '10.00', cost: '7.55', amount: '100.00', costBasis: 'unverified' }],
      costingSnapshots: [{ id: 'cs-1', quotationId: 'qt-1', lineId: 'ql-1', modelVersion: '1', createdAt: context.now, actorId: 'sales', actor: 'sales', input: { fileIds: ['cost-secret-file'] } as any, result: { cost: '7.55', proposedPrice: '10.00' } as any, appliedPrice: true, target: {} as any, supplier: null, files: [] }],
      approval: {
        id: 'ap-1', requesterId: 'sales', reviewerId: 'leader', status: 'pending', submittedAt: context.now,
        note: '低于目标毛利，成本 ¥7.55',
        fileIds: ['quote-pub-file', 'cost-secret-file'],
        costingRefs: [{ lineId: 'ql-1', snapshotId: 'cs-1', modelVersion: '1' }],
        pricingTrialRefs: [{ lineId: 'ql-1', trialId: 'tr-1', position: 1, unit: '米' }],
        details: [
          { label: '报价', value: 'QT-26-001' },
          { label: '客户', value: '客户A' },
          { label: '金额', value: 'USD 100.00' },
          { label: '贸易与付款', value: 'FOB / T/T' },
          { label: '有效期', value: '2026-12-31' },
          { label: '低于 MOQ', value: '羊毛面料 / SKU-SEC-1：低于 200 米' },
          { label: '核算依据', value: '供应商报价；单位参考成本 7.55 USD/米' },
          { label: '本行整笔费用分摊', value: '20 USD ÷ 10 米 = 2 USD/米' },
          { label: '羊毛面料 / SKU-SEC-1', value: '10 米 × 10.00 = 100.00; 成本 7.55; 来源 产品档案 SKU-SEC-1' },
          { label: '条目毛利率 · 羊毛面料 / SKU-SEC-1', value: '24.50%；底价线 30%' },
          { label: '适用最低毛利率', value: '面料最低毛利率 30%' },
          { label: '低于最低毛利率', value: '羊毛面料 / SKU-SEC-1：毛利率 24.50% 低于 30%' },
        ],
      },
      approvalHistory: [{
        id: 'ap-old', requesterId: 'sales', reviewerId: 'leader', status: 'rejected', submittedAt: context.now,
        note: '退回核实成本 $7.55',
        fileIds: ['quote-pub-file', 'cost-secret-file'],
        costingRefs: [{ lineId: 'ql-1', snapshotId: 'cs-1', modelVersion: '1' }],
        details: [
          { label: '金额', value: 'USD 100.00' },
          { label: '核算快照', value: '7.55 USD/米' },
          { label: '羊毛面料 / SKU-SEC-1', value: '成本 7.55' },
        ],
      }],
      feedback: [{
        id: 'fb-1', quotationId: 'qt-1', createdAt: context.now, actorId: 'sales', actor: 'sales',
        input: { kind: 'considering' } as any,
        target: { code: 'QT-26-001', revision: 1, customerId: 'c1', customerName: '客户A', status: 'Sent', convertedOrderId: null, currency: 'USD', total: '100.00', validUntil: '2026-12-31', deliveryTerms: 'FOB', paymentTerms: 'T/T', lines: [{ id: 'ql-1', productId: 'prod-1', sourceDevId: '', sourceVersionId: '', name: '羊毛面料', style: 'SKU-SEC-1', specification: '', qty: '10', unit: '米', price: '10.00', cost: '7.55', amount: '100.00' }], costingSnapshotIds: ['cs-1'] },
        files: [],
      }],
    } as any];
    const snapshot = structuredClone(state);

    // 1) QC（无 pricing:read / procurement:write / reports:admin / quotations:approve / sensitive:cost）全部脱敏
    const qcView = projectState(state, actor(['products:read', 'suppliers:read', 'quotations:read', 'procurement:read', 'qc:read'], 'qc-user'), empty, 'owner').state;
    const qcProd: any = qcView.market.products[0];
    expect(qcProd.cost).toBe('');
    expect(qcProd.costMasked).toBe(true);
    expect(qcProd.sources[0].price).toBe('');
    expect(qcProd.sources[0].priceMasked).toBe(true);
    expect(qcProd.sources[0].quoteTerms).toBeUndefined();
    expect(qcProd.sources[0].note).not.toContain('38.00');
    expect(qcProd.priceHistory[0]).toMatchObject({ from: '', to: '已隐藏' });
    expect(qcProd.priceHistory[0].newTerms).toBeUndefined();
    expect(qcProd.priceHistory[1]).toMatchObject({ from: '已隐藏', to: '已隐藏' });
    expect(qcProd.priceHistory[1].previousTerms).toBeUndefined();
    expect(qcProd.priceHistory[1].newTerms).toBeUndefined();
    expect(qcProd.priceHistory[1].note).not.toContain('38.00');
    expect(qcView.events[0].text).not.toContain('38.00');

    const qcQuote = qcView.market.quotations[0];
    expect(qcQuote.requiresApproval).toBe(true);
    expect(qcQuote.lines[0].cost).toBe('');
    expect(qcQuote.costingSnapshots).toEqual([]);
    expect(qcQuote.approval?.costingRefs).toBeUndefined();
    expect(qcQuote.approval?.pricingTrialRefs).toBeUndefined();
    expect(qcQuote.approval?.fileIds).toEqual(['quote-pub-file']);
    expect(qcQuote.approval?.note).not.toContain('7.55');
    expect(qcQuote.approval?.details.map(d => d.label)).toEqual(['报价', '客户', '金额', '贸易与付款', '有效期', '低于 MOQ']);
    expect(qcQuote.approvalHistory?.[0].details.map(d => d.label)).toEqual(['金额']);
    expect(qcQuote.approvalHistory?.[0].fileIds).toEqual(['quote-pub-file']);
    expect(qcQuote.approvalHistory?.[0].costingRefs).toBeUndefined();
    expect(qcQuote.approvalHistory?.[0].note).not.toContain('7.55');
    expect(qcQuote.feedback?.[0].target.lines[0].cost).toBe('');
    expect(qcQuote.feedback?.[0].target.costingSnapshotIds).toEqual([]);
    expect(qcView.files.map(f => f.id)).toEqual(['quote-pub-file']);
    expect(JSON.stringify(qcView)).not.toMatch(/42\.50|38\.00|35\.00|7\.55|cost-secret-file|trim-terms-file/);

    // 2) 有 procurement:write + products:read 但无 suppliers:read：可读 product.cost，但屏蔽 sources/priceHistory 报价与 quoteTerms 及 product 事件报价
    const noSupView = projectState(state, actor(['products:read', 'procurement:write', 'procurement:read'], 'buyer-nosup'), empty, 'owner').state;
    const noSupProd: any = noSupView.market.products[0];
    expect(noSupProd.cost).toBe('42.50');
    expect(noSupProd.sources[0].price).toBe('');
    expect(noSupProd.sources[0].quoteTerms).toBeUndefined();
    expect(noSupProd.priceHistory[1]).toMatchObject({ from: '已隐藏', to: '已隐藏' });
    expect(noSupView.events[0].text).not.toContain('38.00');
    expect(noSupView.events[0].text).toContain('已隐藏');

    // 3) 仅有 quotations:read + quotations:write（无 pricing:read / reports:admin / quotations:approve / sensitive:cost）：报价成本仍脱敏
    const quoteWriterView = projectState(state, actor(['quotations:read', 'quotations:write'], 'qw-user'), empty, 'owner').state;
    expect(quoteWriterView.market.quotations[0].lines[0].cost).toBe('');
    expect(quoteWriterView.market.quotations[0].costingSnapshots).toEqual([]);
    expect(quoteWriterView.market.quotations[0].approval?.details.map(d => d.label)).toEqual(['报价', '客户', '金额', '贸易与付款', '有效期', '低于 MOQ']);

    // 4) LOGISTICS（有 procurement:write + suppliers:read + products:read + quotations:read，无 pricing:read）：产品采购价可读，报价成本仍脱敏
    const logiView = projectState(state, actor(['products:read', 'suppliers:read', 'procurement:write', 'quotations:read'], 'logi-user'), empty, 'owner').state;
    expect(logiView.market.products[0].cost).toBe('42.50');
    expect(logiView.market.products[0].sources?.[0].price).toBe('38.00');
    expect(logiView.market.quotations[0].lines[0].cost).toBe('');
    expect(logiView.market.quotations[0].costingSnapshots).toEqual([]);

    // 5) 正常业务员 / 定价员 / 审批人（无 sensitive:profit）：保留成本与 9 条非毛利详情，剥离 3 条毛利率/底价线详情
    for (const perms of [
      ['products:read', 'suppliers:read', 'quotations:read', 'pricing:read', 'procurement:write'],
      ['products:read', 'suppliers:read', 'quotations:read', 'pricing:read', 'reports:admin', 'sensitive:cost'],
      ['quotations:read', 'quotations:approve'],
    ]) {
      const okView = projectState(state, actor(perms, 'ok-user'), empty, 'owner').state;
      expect(okView.market.quotations[0].lines[0].cost).toBe('7.55');
      expect(okView.market.quotations[0].costingSnapshots).toHaveLength(1);
      expect(okView.market.quotations[0].approval?.details).toHaveLength(9);
      expect(okView.market.quotations[0].approval?.pricingTrialRefs).toBeUndefined();
    }
    // 持 sensitive:profit 的财务 / 领导：完整保留全部 12 条（含毛利率与底价线详情）
    const profitView = projectState(state, actor(['quotations:read', 'quotations:approve', 'sensitive:profit'], 'boss-user'), empty, 'owner').state;
    expect(profitView.market.quotations[0].approval?.details).toHaveLength(12);
    expect(profitView.market.quotations[0].approval?.pricingTrialRefs).toHaveLength(1);

    // 原始状态零污染
    expect(state).toEqual(snapshot);
  });

  it('Wave 151 Pack A R2: blocks materialUses[].offer/terms.fileIds, marginFloor/pricingTrialId, currency-less cost notes & notifications, and preserves quotationNeedsApproval', async () => {
    const { quotationNeedsApproval } = await import('../shared/mistMarket');
    const state = empty();
    state.files = [
      { ...file('quote-pub', 'owner'), sha256: '1'.repeat(64) },
      { ...file('offer-terms-secret', 'owner'), sha256: '2'.repeat(64) },
      { ...file('cost-snap-secret', 'owner'), sha256: '3'.repeat(64) },
    ];
    state.market.suppliers = [{ id: 'sup-1', code: 'S1', name: '隐秘工厂' } as any];
    const matUse = {
      id: 'mu-1', nature: 'existing', position: '门襟', specification: '18mm', color: '黑', perPiece: '5', unit: '个',
      provider: 'company', colorMode: 'specified', colorReference: '', selectedAt: context.now, selectedBy: 'sales',
      catalog: { id: 'tr-1', sku: 'TR-1', name: '四孔扣', supplierCode: 'SC', composition: '', specification: '', color: '黑', unit: '个', specs: {}, fileIds: [] },
      offer: { supplierId: 'sup-1', supplierName: '隐秘工厂', supplierCode: 'SC', price: '3.60', currency: 'CNY', moq: '50', leadDays: 10, terms: { date: '2026-11-01', unit: '打', fileIds: ['offer-terms-secret'] } },
    };
    state.market.products = [{
      id: 'garment-1', sku: 'G-1', name: '羊毛大衣', category: 'garment', status: 'active', season: 'AW26',
      supplierId: 'sup-1', supplierCode: '', composition: '', specification: '', color: '', unit: '件', cost: '95.00', currency: 'USD',
      sourceDevId: '', sourceVersionId: '', fileIds: [], note: '', createdAt: context.now, updatedAt: context.now,
      materialUses: [matUse],
    } as any];
    state.versions = [{
      id: 'ver-1', devId: 'dev-1', label: 'R1-A', factoryId: 'sup-1', factory: '隐秘工厂', sample: 'S1', sampleQuantity: 1,
      size: 'M', fabric: '', img: 'coat', fileIds: [], returnedAt: null, qc: null, confirmations: [], archivedAt: null, note: '',
      materialUses: [structuredClone(matUse)],
    } as any];
    // 一张原本无需审批的健康报价（price 20 > cost 10, costBasis: 'product', 未破底价线）
    state.market.quotations = [{
      id: 'qt-ok', code: 'QT-26-002', customerId: 'c1', currency: 'USD', season: 'AW26', validUntil: '2026-12-31',
      deliveryTerms: 'FOB', paymentTerms: 'T/T', status: 'Draft', total: '200.00', deliveryEvidence: '', responseEvidence: '',
      requiresApproval: false, convertedOrderId: null, fileIds: ['quote-pub'], note: '', createdAt: context.now, updatedAt: context.now,
      lines: [{
        id: 'ql-ok', productId: 'garment-1', sourceDevId: '', sourceVersionId: '', name: '羊毛大衣', style: 'G-1',
        specification: '', qty: '10', unit: '件', price: '20.00', cost: '10.00', amount: '200.00', costBasis: 'product',
        pricingTrialId: 'trial-secret-1',
        marginFloor: { id: 'mf-1', family: 'garment', version: 2, minMarginPercent: '18.5', effectiveFrom: '2026-11-01' },
      }],
      costingSnapshots: [{ id: 'cs-2', quotationId: 'qt-ok', lineId: 'ql-ok', modelVersion: '1', createdAt: context.now, actorId: 'sales', actor: 'sales', input: { fileIds: ['cost-snap-secret'] } as any, result: {} as any, appliedPrice: false, target: {} as any, supplier: null, files: [] }],
      approval: {
        id: 'ap-plain', requesterId: 'qc-user', reviewerId: 'leader', status: 'rejected', submittedAt: context.now,
        note: '毛利率 12.5% 低于底线 18.5%，成本 10.00，底价 15.00，加成率 20%',
        fileIds: ['quote-pub', 'cost-snap-secret'],
        details: [{ label: '金额', value: 'USD 200.00' }],
      },
      approvalHistory: [{
        id: 'ap-h-plain', requesterId: 'qc-user', reviewerId: 'leader', status: 'rejected', submittedAt: context.now,
        note: '请核实成本 9.80 与毛利 15%',
        fileIds: ['quote-pub', 'cost-snap-secret'],
        details: [{ label: '金额', value: 'USD 200.00' }],
      }],
      feedback: [{
        id: 'fb-plain', quotationId: 'qt-ok', createdAt: context.now, actorId: 'sales', actor: 'sales',
        input: { kind: 'considering' } as any,
        target: {
          code: 'QT-26-002', revision: 1, customerId: 'c1', customerName: 'C', status: 'Sent', convertedOrderId: null,
          currency: 'USD', total: '200.00', validUntil: '2026-12-31', deliveryTerms: 'FOB', paymentTerms: 'T/T',
          lines: [{
            id: 'ql-ok', productId: 'garment-1', sourceDevId: '', sourceVersionId: '', name: '羊毛大衣', style: 'G-1',
            specification: '', qty: '10', unit: '件', price: '20.00', cost: '10.00', amount: '200.00', costBasis: 'product',
            pricingTrialId: 'trial-secret-1',
            marginFloor: { id: 'mf-1', family: 'garment', version: 2, minMarginPercent: '18.5', effectiveFrom: '2026-11-01' },
          }],
          costingSnapshotIds: ['cs-2'],
        },
        files: [],
      }],
    } as any];
    state.notifications = [{
      id: 'nt-1', title: 'QT-26-002 报价审批已退回', detail: '领导：成本 10.00，毛利率 12.5% 低于底线 18.5%',
      recipientIds: ['qc-user'], target: { view: 'quotations', id: 'qt-ok' }, createdAt: context.now, category: 'general',
    } as any];
    const snapshot = structuredClone(state);

    const qcView = projectState(state, actor(['products:read', 'suppliers:read', 'quotations:read', 'qc:read'], 'qc-user'), empty, 'owner').state;
    // 1) materialUses[].offer 及 terms.fileIds 对 QC 彻底隐藏
    expect(qcView.market.products[0].materialUses?.[0].offer).toBeUndefined();
    expect(qcView.versions[0].materialUses?.[0].offer).toBeUndefined();
    expect(qcView.files.map(f => f.id)).toEqual(['quote-pub']);
    // 2) marginFloor / pricingTrialId 彻底剥离
    const qcLine = qcView.market.quotations[0].lines[0];
    expect(qcLine.cost).toBe('');
    expect(qcLine.costMasked).toBe(true);
    expect(qcLine.marginFloor).toBeUndefined();
    expect(qcLine.pricingTrialId).toBeUndefined();
    const qcFbLine = qcView.market.quotations[0].feedback?.[0].target.lines[0];
    expect(qcFbLine?.marginFloor).toBeUndefined();
    expect(qcFbLine?.pricingTrialId).toBeUndefined();
    expect(qcFbLine?.costMasked).toBe(true);
    // 3) 健康报价脱敏后 requiresApproval 仍为 false，quotationNeedsApproval 不误判
    expect(qcView.market.quotations[0].costMasked).toBe(true);
    expect(qcView.market.quotations[0].requiresApproval).toBe(false);
    expect(quotationNeedsApproval(qcView.market.quotations[0])).toBe(false);
    // 4) 无货币符号的成本/毛利/底价/加成文本在 note 和通知里全部脱敏
    const serialized = JSON.stringify(qcView);
    expect(serialized).not.toMatch(/3\.60|10\.00|12\.5|18\.5|15\.00|9\.80|20%|trial-secret-1|offer-terms-secret|cost-snap-secret/);
    expect(qcView.notifications[0].detail).toContain('已隐藏');
    // 原始状态零污染
    expect(state).toEqual(snapshot);
  });

  it('Wave 151 Pack A R3: masks Chinese comparator and English cost/margin/markup phrases linearly without harming plain text', async () => {
    const { maskQuotationCostText } = await import('./access');
    const masked = maskQuotationCostText('毛利率低于 18.5%，成本约 12.40，底价不足 15，unit cost 11.2, margin floor 18.5%, markup 25%, cost: 9.8；交期 30 天，MOQ 500');
    expect(masked).not.toMatch(/18\.5|12\.40|15|11\.2|25%|9\.8/);
    expect(masked).toContain('已隐藏');
    expect(masked).toContain('交期 30 天');
    expect(masked).toContain('MOQ 500');
    const stress = maskQuotationCostText('成本' + ' '.repeat(20000) + '12.3');
    expect(typeof stress).toBe('string');
  });

  it('W155 MaskUnify: isPlainObject, unwrapProposalCommand, recursive agent.proposal.create fail-closed, WeakSet cycles, non-plain objects, and non-array summaries', async () => {
    const { isPlainObject, unwrapProposalCommand } = await import('./access');
    class SecretBox {
      price = 999;
      taxAmount = 13000;
      accountNo = '6222021012345678';
      toJSON() { return { price: 999, taxAmount: 13000, accountNo: '6222021012345678' }; }
    }
    const nullProto = Object.create(null);
    nullProto.price = 123;
    nullProto.qty = 5;

    // 1. isPlainObject
    expect(isPlainObject({})).toBe(true);
    expect(isPlainObject(Object.create(null))).toBe(true);
    expect(isPlainObject(null)).toBe(false);
    expect(isPlainObject([])).toBe(false);
    expect(isPlainObject(new Date())).toBe(false);
    expect(isPlainObject(new Map())).toBe(false);
    expect(isPlainObject(new Set())).toBe(false);
    expect(isPlainObject(new SecretBox())).toBe(false);

    // 2. unwrapProposalCommand: 1-layer, 2-layer, 10-layer tooDeep, circular, non-plain, non-string type
    const wrap = (depth: number, inner: { type: string; payload: Record<string, unknown> }) => {
      let cur: any = { command: inner, summary: ['外层'] };
      for (let i = 1; i < depth; i++) cur = { command: { type: 'agent.proposal.create', payload: cur }, summary: [`层${i}`] };
      return cur;
    };
    expect(unwrapProposalCommand('agent.proposal.create', wrap(1, { type: 'fulfillment.procurement.save', payload: { price: 10 } }))).toMatchObject({ targetType: 'fulfillment.procurement.save', tooDeep: false, invalid: false });
    expect(unwrapProposalCommand('agent.proposal.create', wrap(2, { type: 'market.supplier.bank.save', payload: { accountNo: '6222021012345678' } }))).toMatchObject({ targetType: 'market.supplier.bank.save', tooDeep: false, invalid: false });
    expect(unwrapProposalCommand('agent.proposal.create', wrap(10, { type: 'orders.save', payload: { amount: 100 } }))).toMatchObject({ tooDeep: true, invalid: true });
    expect(unwrapProposalCommand('agent.proposal.create', { command: { type: 'orders.save', payload: new Map() } })).toMatchObject({ invalid: true });
    expect(unwrapProposalCommand('agent.proposal.create', { command: { type: 123, payload: {} } })).toMatchObject({ invalid: true });
    const cycWrap: any = {};
    cycWrap.command = { type: 'agent.proposal.create', payload: cycWrap };
    expect(unwrapProposalCommand('agent.proposal.create', cycWrap)).toMatchObject({ invalid: true, tooDeep: false });

    // 3. maskProcurementPriceInput: 1-layer, 2-layer, 10-layer fail-closed, Date/Map/Set/SecretBox, circular, DAG shared, non-procurement preserved
    const shared = { qty: 10, price: 25 };
    const oneLayerProc = maskProcurementPriceInput('agent.proposal.create', {
      command: {
        type: 'fulfillment.procurement.return',
        payload: { freight: 80, deduction: 50, price: 12, createdAt: new Date('2026-12-20T00:00:00Z'), map: new Map([['price', 77]]), set: new Set(['USD 88']), box: new SecretBox(), a: shared, b: shared, nullProto },
      },
      summary: ['退货单价 USD 12，运费 CNY 80'],
    });
    expect(oneLayerProc).toEqual({
      command: {
        type: 'fulfillment.procurement.return',
        payload: { createdAt: '2026-12-20T00:00:00.000Z', map: '[RedactedObject]', set: '[RedactedObject]', box: '[RedactedObject]', a: { qty: 10 }, b: { qty: 10 }, nullProto: { qty: 5 } },
      },
      summary: ['退货已隐藏，运费 已隐藏'],
    });
    const twoLayerProc = maskProcurementPriceInput('agent.proposal.create', wrap(2, { type: 'fulfillment.procurement.save', payload: { price: 12, note: 'USD 12' } }));
    expect(JSON.stringify(twoLayerProc)).not.toMatch(/12|USD/);
    const deepOrder = maskProcurementPriceInput('agent.proposal.create', wrap(10, { type: 'orders.save', payload: { price: 99, freight: 88, note: 'USD 99' } }));
    expect(JSON.stringify(deepOrder)).not.toMatch(/99|88|USD/);
    const normalWrappedOrder = { command: { type: 'orders.save', payload: { amount: 1000 } }, summary: ['订单 1000'] };
    expect(maskProcurementPriceInput('agent.proposal.create', normalWrappedOrder)).toEqual(normalWrappedOrder);
    const cycProcLeaf: any = { price: 50, note: 'USD 50' };
    cycProcLeaf.self = cycProcLeaf;
    expect(maskProcurementPriceInput('fulfillment.procurement.save', cycProcLeaf)).toEqual({ note: '已隐藏', self: '[Circular]' });
    expect(maskProcurementPriceInput('agent.proposal.create', { command: { type: 'agent.proposal.create', payload: cycWrap }, summary: ['USD 50'] })).toMatchObject({ summary: ['已隐藏'] });

    // 4. maskTaxBaseInput: non-plain objects (Date/Map/Set/SecretBox) & circular wrapper
    const taxNonPlain = maskTaxBaseInput('payable.bill.register', {
      at: new Date('2026-12-20T00:00:00Z'),
      map: new Map([['taxAmount', 13000]]),
      set: new Set(['13%']),
      box: new SecretBox(),
      taxAmount: 13000,
    });
    expect(taxNonPlain).toEqual({
      at: '2026-12-20T00:00:00.000Z',
      map: '[RedactedObject]',
      set: '[RedactedObject]',
      box: '[RedactedObject]',
    });

    // 5. projectState agentProposals: 1/2/10-layer procurement, tax-base, supplier bank, payable.request payload masking, non-array summary, circular refs, non-plain payloads
    const state = empty();
    const cycBankPayload: any = {
      accountNo: '6222 0210 1234 5678',
      swift: 'MOCKUS33',
      summary: ['转至 6222 0210 1234 5678 · SWIFT MOCKUS33'],
      map: new Map([['swift', 'MOCKUS33']]),
      at: new Date('2026-12-20T00:00:00Z'),
      box: new SecretBox(),
    };
    cycBankPayload.self = cycBankPayload;
    state.agentProposals = [
      {
        id: 'p-tax-2', ownerId: 'qc-u', state: 'pending',
        command: { type: 'agent.proposal.create', payload: wrap(2, { type: 'rebate.claim.approve', payload: { id: 'c-1', amount: 12000, reason: '核准 12000.00 CNY' } }) },
        summary: '核准 12000.00 CNY',
      },
      {
        id: 'p-tax-10', ownerId: 'qc-u', state: 'pending',
        command: { type: 'agent.proposal.create', payload: wrap(10, { type: 'payable.bill.register', payload: { taxAmount: 13000, taxRate: '13%', note: '税额 13000' } }) },
        summary: ['深层税额 13000.00 CNY', '税率 13%'],
      },
      {
        id: 'p-tax-nonplain', ownerId: 'qc-u', state: 'pending',
        command: { type: 'payable.bill.register', payload: new SecretBox() },
        summary: '税额 13000.00 CNY',
      },
      {
        id: 'p-proc-2', ownerId: 'qc-u', state: 'pending',
        command: { type: 'agent.proposal.create', payload: wrap(2, { type: 'fulfillment.procurement.save', payload: { price: 88, unitPrice: 88, note: 'USD 88' } }) },
        summary: '单价 USD 88',
      },
      {
        id: 'p-proc-10', ownerId: 'qc-u', state: 'pending',
        command: { type: 'agent.proposal.create', payload: wrap(10, { type: 'orders.save', payload: { price: 77, freight: 66, note: 'USD 77' } }) },
        summary: ['单价 USD 77'],
      },
      {
        id: 'p-bank-2', ownerId: 'qc-u', state: 'pending',
        command: {
          type: 'agent.proposal.create',
          payload: {
            command: {
              type: 'agent.proposal.create',
              payload: {
                command: { type: 'market.supplier.bank.save', payload: { accountNo: '6222 0210 1234 5678', swift: 'MOCKUS33' } },
                summary: ['内层 6222 0210 1234 5678 · MOCKUS33'],
              },
            },
            summary: ['中层 MOCKUS33'],
          },
        },
        summary: ['外层 6222 0210 1234 5678 · SWIFT MOCKUS33'],
      },
      {
        id: 'p-bank-10', ownerId: 'qc-u', state: 'pending',
        command: { type: 'agent.proposal.create', payload: wrap(10, { type: 'market.supplier.bank.save', payload: { accountNo: '6222021012345678', swift: 'MOCKUS33' } }) },
        summary: ['深层 6222021012345678 · SWIFT MOCKUS33'],
      },
      {
        id: 'p-payreq-payload', ownerId: 'qc-u', state: 'pending',
        command: { type: 'payable.request.submit', payload: cycBankPayload },
        summary: '付款至 6222 0210 1234 5678 · SWIFT MOCKUS33',
      },
    ] as any;

    const projected = projectState(state, actor(['procurement:read', 'suppliers:read', 'qc:read'], 'qc-u'), empty, 'owner').state.agentProposals!;
    const byId = (id: string) => projected.find(p => p.id === id)!;
    const pTax2 = byId('p-tax-2');
    expect(pTax2.summary).toEqual(['核准 已隐藏']);
    expect(JSON.stringify(pTax2)).not.toContain('12000');
    const pTax10 = byId('p-tax-10');
    expect(JSON.stringify(pTax10)).not.toMatch(/13000|13%/);
    const pTaxNonPlain = byId('p-tax-nonplain');
    expect(pTaxNonPlain.command.payload).toEqual({});
    expect(pTaxNonPlain.summary).toEqual(['已隐藏']);
    const pProc2 = byId('p-proc-2');
    expect(pProc2.summary).toEqual(['已隐藏']);
    expect(JSON.stringify(pProc2)).not.toMatch(/88|USD/);
    const pProc10 = byId('p-proc-10');
    expect(JSON.stringify(pProc10)).not.toMatch(/77|66|USD/);
    const pBank2 = byId('p-bank-2');
    expect(JSON.stringify(pBank2)).not.toMatch(/6222|MOCKUS33/);
    expect(pBank2.summary[0]).toContain('****5678');
    const pBank10 = byId('p-bank-10');
    expect(JSON.stringify(pBank10)).not.toMatch(/6222|MOCKUS33/);
    const pPayReq = byId('p-payreq-payload');
    expect(pPayReq.summary).toEqual(['付款至 ****5678']);
    expect(pPayReq.command.payload).toEqual({
      accountNo: '****5678',
      summary: ['转至 ****5678'],
      map: '[RedactedObject]',
      at: '2026-12-20T00:00:00.000Z',
      box: '[RedactedObject]',
      self: '[Circular]',
    });
    expect(JSON.stringify(pPayReq)).not.toMatch(/6222|MOCKUS33|999|13000/);
  });

  it('W155 Neon red-team fixes: non-string command.type, expanded bank fields, two-pass price text, diamond DAG & deep nesting, command sibling strip, short accountNo, fake Date & __proto__', async () => {
    const { unwrapProposalCommand } = await import('./access');

    // BLOCKER 1: non-string command.type fail-closed masks both procurement price & tax base payloads
    const badTypeState = empty();
    badTypeState.agentProposals = [
      {
        id: 'p-bad-type',
        ownerId: 'qc-u',
        state: 'pending',
        command: {
          type: 123 as any,
          extraPrice: 99999,
          payload: {
            price: 99,
            freight: 20,
            note: 'USD 99',
            amount: 11800,
            receiptId: 'r1',
            taxNote: '税额 13000，到账 11800 CNY',
          },
        },
        summary: ['PO#1 USD 15.00', '税额 13000.00 CNY', '账号 6222021012345678'],
      },
      {
        id: 'p-null-cmd',
        ownerId: 'qc-u',
        state: 'pending',
        command: null as any,
        summary: ['数量 500 USD 12.5', '税率 13%', 'SWIFT MOCKUS33'],
      },
      {
        id: 'p-cmd-sibling',
        ownerId: 'qc-u',
        state: 'pending',
        command: {
          type: 'fulfillment.procurement.save',
          extraPrice: 'USD 888',
          payload: { price: 88, note: '报价1 USD 12.50/件' },
        },
        summary: ['报价1 USD 12.50/件'],
      },
      {
        id: 'p-bank-expanded',
        ownerId: 'qc-u',
        state: 'pending',
        command: {
          type: 'payable.request.submit',
          extraSwift: 'ICBKCNBJ',
          payload: {
            iban: 'DE89370400440532013000',
            bic: 'ICBKCNBJ',
            swiftCode: 'MOCKUS33',
            beneficiaryAccount: '6222021012345678',
            bankAccount: '6222021012345678',
            payeeAccount: '6222 0210 1234 5678',
            payeeSnapshot: '工商银行 6222 0210 1234 5678 · SWIFT MOCKUS33',
            customRef: '参考 ICBKCNBJ / 6222021012345678',
            summary: [{ text: '账号 6222021012345678' }],
          },
        },
        summary: ['2026年 付款至 ICBKCNBJ'],
      },
      {
        id: 'p-short-acct',
        ownerId: 'qc-u',
        state: 'pending',
        command: {
          type: 'market.supplier.bank.save',
          payload: { accountNo: 2026, note: '2026年 尾号 2026' },
        },
        summary: ['2026年 账号 2026'],
      },
    ] as any;
    const redTeamOut = projectState(badTypeState, actor(['procurement:read', 'suppliers:read', 'qc:read'], 'qc-u'), empty, 'owner').state.agentProposals!;
    const rtById = (id: string) => redTeamOut.find(p => p.id === id)!;

    const pBad = rtById('p-bad-type');
    expect(Object.keys(pBad.command)).toEqual(['type', 'payload']);
    expect(pBad.command.payload).toEqual({ taxNote: '已隐藏，到账 已隐藏', note: '已隐藏' });
    expect(JSON.stringify(pBad)).not.toMatch(/99999|99|11800|13000|r1|USD|15\.00|6222021012345678/);

    const pNull = rtById('p-null-cmd');
    expect(pNull.command).toEqual({ type: '', payload: {} });
    expect(JSON.stringify(pNull)).not.toMatch(/12\.5|USD|13%|MOCKUS33/);

    const pSib = rtById('p-cmd-sibling');
    expect(Object.keys(pSib.command)).toEqual(['type', 'payload']);
    expect(JSON.stringify(pSib)).not.toMatch(/888|88|12\.50|USD/);

    const pBankExp = rtById('p-bank-expanded');
    expect(Object.keys(pBankExp.command)).toEqual(['type', 'payload']);
    expect(pBankExp.command.payload).toEqual({
      iban: '****3000',
      beneficiaryAccount: '****5678',
      bankAccount: '****5678',
      payeeAccount: '****5678',
      payeeSnapshot: '工商银行 ****5678',
      customRef: '参考 已隐藏 / ****5678',
      summary: [{ text: '账号 ****5678' }],
    });
    expect(pBankExp.summary).toEqual(['2026年 付款至 已隐藏']);
    expect(JSON.stringify(pBankExp)).not.toMatch(/DE893704|ICBKCNBJ|MOCKUS33|62220210/);

    const pShort = rtById('p-short-acct');
    expect(pShort.command.payload).toEqual({ accountNo: '****', note: '2026年 尾号 ****' });
    expect(pShort.summary).toEqual(['2026年 账号 ****']);

    // SHOULD_FIX 3: two-pass PROCUREMENT_PRICE_TEXT avoids leaving trailing amounts
    expect(maskProcurementPriceText('PO#1 USD 15.00')).toBe('PO#1 已隐藏');
    expect(maskProcurementPriceText('数量 500 USD 12.5')).toBe('数量 500 已隐藏');
    expect(maskProcurementPriceText('报价1 USD 12.50/件')).toBe('报价1 已隐藏');
    expect(maskProcurementPriceText('层1 USD 15')).toBe('层1 已隐藏');

    // SHOULD_FIX 4: 30-layer diamond DAG completes in linear time & 100-layer nesting fails closed without stack overflow
    let dag: any = { price: 12, taxAmount: 13000, accountNo: '6222021012345678', note: 'USD 12 税额 13000' };
    for (let i = 0; i < 30; i++) dag = { a: dag, b: dag };
    let deep100: any = { price: 12, taxAmount: 13000, note: 'USD 12' };
    for (let i = 0; i < 100; i++) deep100 = { next: deep100 };

    const t0 = performance.now();
    const dagProc = maskProcurementPriceInput('fulfillment.procurement.save', dag);
    const dagTax = maskTaxBaseInput('payable.bill.register', dag);
    const deepProc = maskProcurementPriceInput('fulfillment.procurement.save', deep100);
    const deepTax = maskTaxBaseInput('payable.bill.register', deep100);
    expect(performance.now() - t0).toBeLessThan(200);
    expect(dagProc.a).toBe(dagProc.b);
    expect(dagTax.a).toBe(dagTax.b);
    let curProc: any = deepProc;
    for (let i = 0; i < 64; i++) curProc = curProc.next;
    expect(curProc).toBe('[RedactedObject]');
    let curTax: any = deepTax;
    for (let i = 0; i < 64; i++) curTax = curTax.next;
    expect(curTax).toBe('[RedactedObject]');

    // NITs: Object.create(Date.prototype), __proto__ key, 8-layer maskTaxBaseInput off-by-one, invalid leaf targetType
    const fakeDate = Object.create(Date.prototype);
    const protoPayload = JSON.parse('{"__proto__":{"polluted":true},"price":10,"taxAmount":13000,"ok":1}');
    const maskedProtoProc = maskProcurementPriceInput('fulfillment.procurement.save', protoPayload);
    expect(({} as any).polluted).toBeUndefined();
    expect(Object.prototype.hasOwnProperty.call(maskedProtoProc, '__proto__')).toBe(true);
    expect(maskProcurementPriceInput('fulfillment.procurement.save', { d: fakeDate })).toEqual({ d: '[RedactedObject]' });
    expect(maskTaxBaseInput('payable.bill.register', { d: fakeDate })).toEqual({ d: '[RedactedObject]' });

    let wrap8: any = { command: { type: 'payable.bill.register', payload: { invoiceNo: 'VAT-008', amount: 113000, taxAmount: 13000, taxRate: '13%' } } };
    for (let i = 1; i < 8; i++) wrap8 = { command: { type: 'agent.proposal.create', payload: wrap8 } };
    const out8 = maskTaxBaseInput('agent.proposal.create', wrap8);
    let leaf8: any = out8;
    for (let i = 0; i < 8; i++) leaf8 = leaf8.command.payload;
    expect(leaf8).toEqual({ invoiceNo: 'VAT-008', amount: 113000 });

    expect(unwrapProposalCommand('agent.proposal.create', { command: { type: 'payable.bill.register', payload: new Map() } })).toEqual({
      targetType: '',
      tooDeep: false,
      invalid: true,
    });
  });

  it('W158 MaskHardening: normalizes supplier bank keys and enforces global node visit budget on adversarial diamond DAGs', () => {
    // P1-1: case / underscore / hyphen variants of supplier bank account & drop keys
    const normState = empty();
    normState.agentProposals = [
      {
        id: 'p-bank-norm',
        ownerId: 'qc-u',
        state: 'pending',
        command: {
          type: 'market.supplier.bank.save',
          payload: {
            SWIFT: 'SWFTUS11',
            SwiftCode: 'SWFTCN22',
            swift_code: 'SWFTDE33',
            'swift-code': 'SWFTGB44',
            BIC: 'BICXFR55',
            IBAN: 'DE89370400440532013000',
            account_no: '6222021012345678',
            'account-no': '6222021099998888',
            bank_account: '6222021011112222',
            beneficiary_account: '6222021033334444',
            payee_account: '6222021055556666',
            customRef: 'SWFTUS11 / SWFTCN22 / SWFTDE33 / SWFTGB44 / BICXFR55 / 6222021012345678',
          },
        },
        summary: ['汇款至 DE89370400440532013000 / SWFTUS11 / SWFTDE33 / BICXFR55'],
      },
    ] as any;
    const normOut = projectState(normState, actor(['procurement:read', 'suppliers:read', 'qc:read'], 'qc-u'), empty, 'owner').state.agentProposals![0];
    expect(normOut.command.payload).toEqual({
      IBAN: '****3000',
      account_no: '****5678',
      'account-no': '****8888',
      bank_account: '****2222',
      beneficiary_account: '****4444',
      payee_account: '****6666',
      customRef: '已隐藏 / 已隐藏 / 已隐藏 / 已隐藏 / 已隐藏 / ****5678',
    });
    expect(normOut.summary).toEqual(['汇款至 ****3000 / 已隐藏 / 已隐藏 / 已隐藏']);
    expect(JSON.stringify(normOut)).not.toMatch(/SWFTUS11|SWFTCN22|SWFTDE33|SWFTGB44|BICXFR55|DE893704|62220210/);

    // P2-1: 20-layer diamond DAG with back-edge to root (defeats memoization without global visit budget)
    const makeBackEdgeDag = () => {
      const root: Record<string, unknown> = { price: 9876, taxAmount: 54321, account_no: '6222021077776666', SWIFT: 'BACKEDGE1' };
      let node: Record<string, unknown> = { leaf: root, price: 9876, taxAmount: 54321, note: 'USD 9876 税额 54321' };
      for (let i = 0; i < 20; i++) node = { a: node, b: node };
      root.child = node;
      return root;
    };

    // P2-1: 20-layer diamond DAG with 70-layer deep chain at bottom (propagates hitLimit, defeats memoization)
    const makeDeepTailDag = () => {
      let tail: Record<string, unknown> = { price: 9876, taxAmount: 54321, account_no: '6222021077776666', SWIFT: 'DEEPTAIL1' };
      for (let i = 0; i < 70; i++) tail = { next: tail };
      let node: Record<string, unknown> = { tail, price: 9876, taxAmount: 54321, note: 'USD 9876 税额 54321' };
      for (let i = 0; i < 20; i++) node = { a: node, b: node };
      return node;
    };

    const backProc = makeBackEdgeDag();
    const backTax = makeBackEdgeDag();
    const backBank = makeBackEdgeDag();
    const tailProc = makeDeepTailDag();
    const tailTax = makeDeepTailDag();
    const tailBank = makeDeepTailDag();

    const bankState = empty();
    bankState.agentProposals = [
      { id: 'p-dag-back', ownerId: 'qc-u', state: 'pending', command: { type: 'market.supplier.bank.save', payload: backBank }, summary: [makeBackEdgeDag()] },
      { id: 'p-dag-tail', ownerId: 'qc-u', state: 'pending', command: { type: 'market.supplier.bank.save', payload: tailBank }, summary: [makeDeepTailDag()] },
    ] as any;

    const t0 = performance.now();
    const outBackProc = maskProcurementPriceInput('fulfillment.procurement.save', backProc);
    const outBackTax = maskTaxBaseInput('payable.bill.register', backTax);
    const outTailProc = maskProcurementPriceInput('fulfillment.procurement.save', tailProc);
    const outTailTax = maskTaxBaseInput('payable.bill.register', tailTax);
    const outBackWrapProc = maskProcurementPriceInput('agent.proposal.create', {
      command: { type: 'fulfillment.procurement.save', payload: makeBackEdgeDag() },
    });
    const outBackWrapTax = maskTaxBaseInput('agent.proposal.create', {
      command: { type: 'payable.bill.register', payload: makeBackEdgeDag() },
    });
    const outBanks = projectState(bankState, actor(['procurement:read', 'suppliers:read', 'qc:read'], 'qc-u'), empty, 'owner').state.agentProposals!;
    expect(performance.now() - t0).toBeLessThan(200);

    for (const out of [outBackProc, outBackTax, outTailProc, outTailTax, outBackWrapProc, outBackWrapTax]) {
      expect(out).toBe('[RedactedObject]');
      expect(JSON.stringify(out)).not.toMatch(/9876|54321|62220210|BACKEDGE1|DEEPTAIL1/);
    }
    for (const p of outBanks) {
      // projectState normalizes non-plain maskedPayload ('[RedactedObject]') to {}
      expect(p.command.payload).toEqual({});
      expect(p.summary).toEqual(['[RedactedObject]']);
      expect(JSON.stringify(p)).not.toMatch(/9876|54321|62220210|BACKEDGE1|DEEPTAIL1/);
    }
  });
});

describe('W176 maskQuotationCostText', () => {
  it('masks expanded comparison/connector, multi-space, sign/verb, and profit forms without ReDoS or false positives', async () => {
    const { maskQuotationCostText } = await import('./access');
    const samples: Array<[string, RegExp]> = [
      ['退回：毛利率 < 18.5%', /18\.5/],
      ['毛利率   <   18.5%', /18\.5/],
      ['毛利率≤18%', /18%/],
      ['毛利率小于 18.5%', /18\.5/],
      ['毛利率（12.5%）', /12\.5/],
      ['毛利率 = +18.5%', /18\.5/],
      ['毛利率已降至 12.5%', /12\.5/],
      ['毛利额 3500', /3500/],
      ['加价率 12%', /12%/],
      ['毛利率偏低 11%', /11%/],
      ['毛利率仅剩 8%', /8%/],
      ['毛利率 >= 22%', /22%/],
      ['毛利率≥23%', /23%/],
      ['毛利率 > 24%', /24%/],
      ['毛利率大于 25%', /25%/],
      ['毛利率偏高 45%', /45%/],
      ['毛利率<=17%', /17%/],
      ['margin < 18.5%', /18\.5/],
      ['margin below 18.5%', /18\.5/],
      ['margin   is   below   18.5%', /18\.5/],
      ['margin: ~14.2%', /14\.2/],
      ['margin under 17%', /17%/],
      ['margin above 26%', /26%/],
      ['margin is 14.2%', /14\.2/],
      ['unit cost is 11.2', /11\.2/],
      ['cost at 9.5', /9\.5/],
      ['cost of 10.4', /10\.4/],
      ['cost 11.2USD', /11\.2/],
      ['利润率 15%', /15%/],
      ['净利率 12%', /12%/],
      ['净利润率 9.5%', /9\.5/],
      ['利润 8.5%', /8\.5/],
      ['profit 15%', /15%/],
      ['gross profit 18%', /18%/],
      ['net profit is 10%', /10%/],
    ];
    for (const [input, leaked] of samples) {
      const out = maskQuotationCostText(input);
      expect(out, input).toContain('已隐藏');
      expect(out, input).not.toMatch(leaked);
    }

    const safePhrases = [
      '交期 30 天，MOQ 500，数量 1200 件',
      '报价有效期至 2026-12-31，付款方式 T/T 30%',
      '客户反馈（2026-12-01）需加快确认',
      'margin notes for Q4 batch 12',
      'profitability report 2026',
      'cost center 100',
      'margin issue 3 items',
      'non-profit 100 pcs',
      'cost of 2026 exhibition',
      'at cost 100 pcs',
      'at cost 1,000 pcs',
      'cost 12.5 meters',
      'cost 1,000,000 pcs',
    ];
    for (const phrase of safePhrases) {
      expect(maskQuotationCostText(phrase), phrase).toBe(phrase);
    }

    // Punctuation that is NOT a thousands/decimal continuation must still be masked.
    for (const [input, leaked] of [
      ['cost 1,000.', /1,000/],
      ['cost 1,000, urgent', /1,000/],
      ['cost 100.5', /100\.5/],
    ] as Array<[string, RegExp]>) {
      const out = maskQuotationCostText(input);
      expect(out, input).toContain('已隐藏');
      expect(out, input).not.toMatch(leaked);
    }

    const t0 = performance.now();
    for (const stress of [
      '成本' + ' '.repeat(20000) + '12.3',
      'margin' + ' is '.repeat(5000) + 'x',
      'gross profit' + '<='.repeat(5000) + 'x',
      'profit' + '('.repeat(5000) + 'x',
      '毛利率' + '偏低'.repeat(5000) + 'x',
      '毛利率' + ' '.repeat(1000) + '=' + ' '.repeat(1000) + '=' + ' '.repeat(1000) + 'x',
    ]) {
      expect(typeof maskQuotationCostText(stress)).toBe('string');
    }
    expect(performance.now() - t0).toBeLessThan(100);
  });
});

describe('W177 internalSupply.markupPercent read-side redaction', () => {
  it('strips markupPercent non-mutatingly from all 4 order governance slots and agentProposals without sensitive:profit', () => {
    const state = empty();
    const baseContract = {
      kind: 'internal' as const,
      poNumber: '',
      confirmationFileIds: [],
      internalPurpose: '成衣用料',
      receiver: '成衣 / 接收人',
      paymentMethod: 'OTHER' as const,
      depositPercent: 0,
      paymentNote: '内部结算',
      incoterm: 'EXW',
      deliveryPlace: '仓库',
      internalSupply: { group: 'garment' as const, receiverId: 'u-recv', markupPercent: 12.5 },
    };
    const snap = {
      orderId: 'o-fab-1',
      code: 'SO-F-001',
      type: 'fabric' as const,
      customerId: '',
      customer: '成衣 / 接收人',
      season: 'AW27',
      currency: 'CNY',
      due: '2026-12-01',
      contract: structuredClone(baseContract),
      lines: [{ id: 'l-1', name: '精纺面料', style: 'FAB-01', img: 'clay' as const, qty: 100, unit: '米', price: 20 }],
    };
    state.orders = [
      {
        id: 'o-fab-1',
        code: 'SO-F-001',
        type: 'fabric',
        customerId: '',
        customer: '成衣 / 接收人',
        season: 'AW27',
        currency: 'CNY',
        due: '2026-12-01',
        qty: 100,
        lines: 1,
        amount: 2000,
        progress: 0,
        state: '已批准待履约',
        tone: 'ok',
        owner: '面料业务',
        ownerId: 'u-sales',
        img: 'fabric',
        checklist: [],
        handoffAt: null,
        createdAt: '2026-10-01T00:00:00Z',
        updatedAt: '2026-10-01T00:00:00Z',
        governance: {
          contract: structuredClone(baseContract),
          status: 'approved',
          effectiveVersion: 1,
          approvedSnapshot: structuredClone(snap),
          changeDraft: {
            contract: { ...structuredClone(baseContract), internalSupply: { group: 'garment', receiverId: 'u-recv', markupPercent: 15.25 } },
            orderPatch: { season: 'AW27', currency: 'CNY', due: '2026-12-05' },
            lines: structuredClone(snap.lines),
            reason: '调整交期',
            status: 'draft',
          },
          rounds: [
            {
              id: 'r-1',
              kind: 'initial',
              status: 'approved',
              requesterId: 'u-sales',
              reviewerIds: ['u-leader'],
              submittedAt: '2026-10-01T00:00:00Z',
              snapshot: structuredClone(snap),
              reason: '',
            },
          ],
        },
      },
    ];
    state.agentProposals = [
      {
        id: 'p-create',
        ownerId: 'u-sales',
        owner: '面料业务',
        state: 'pending',
        createdAt: '2026-10-01T00:00:00Z',
        summary: ['创建内部面料订单，内部加价 12.5%'],
        command: {
          type: 'order.create',
          payload: {
            type: 'fabric',
            ownerId: 'u-sales',
            governance: structuredClone(baseContract),
          },
        },
      },
      {
        id: 'p-save',
        ownerId: 'u-sales',
        owner: '面料业务',
        state: 'pending',
        createdAt: '2026-10-01T00:00:00Z',
        summary: ['保存合同草稿，内部加成率：18%'],
        command: {
          type: 'order.governance.saveDraft',
          payload: {
            orderId: 'o-fab-1',
            input: { ...structuredClone(baseContract), internalSupply: { group: 'garment', receiverId: 'u-recv', markupPercent: 18 } },
          },
        },
      },
      {
        id: 'p-wrap',
        ownerId: 'u-sales',
        owner: '面料业务',
        state: 'pending',
        createdAt: '2026-10-01T00:00:00Z',
        summary: ['包装提议 markupPercent: 9.5%'],
        command: {
          type: 'agent.proposal.create',
          payload: {
            command: {
              type: 'order.create',
              payload: {
                governance: { internalSupply: { group: 'garment', receiverId: 'u-recv', markupPercent: 9.5 } },
              },
            },
          },
        },
      },
    ];

    const before = structuredClone(state);
    const salesView = projectState(state, actor(['orders:read', 'orders:write'], 'u-sales'), empty, 'owner').state;
    const gov = salesView.orders[0].governance!;
    expect(gov.contract.internalSupply).toEqual({ group: 'garment', receiverId: 'u-recv', markupMasked: true });
    expect('markupPercent' in gov.contract.internalSupply!).toBe(false);
    expect('markupPercent' in gov.approvedSnapshot!.contract.internalSupply!).toBe(false);
    expect('markupPercent' in gov.changeDraft!.contract.internalSupply!).toBe(false);
    expect('markupPercent' in gov.rounds[0].snapshot.contract.internalSupply!).toBe(false);

    const serializedProposals = JSON.stringify(salesView.agentProposals);
    expect(serializedProposals).not.toContain('markupPercent');
    expect(serializedProposals).not.toContain('12.5');
    expect(serializedProposals).not.toContain('18%');
    expect(serializedProposals).not.toContain('9.5');
    expect(salesView.agentProposals![0].summary[0]).toContain('已隐藏');
    expect(salesView.agentProposals![1].summary[0]).toContain('已隐藏');
    expect(salesView.agentProposals![2].summary[0]).toContain('已隐藏');

    // Persisted source state must remain completely untouched
    expect(state).toEqual(before);

    // Actor with sensitive:profit retains full markupPercent everywhere
    const profitView = projectState(state, actor(['orders:read', 'orders:write', 'sensitive:profit'], 'u-sales'), empty, 'owner').state;
    const pGov = profitView.orders[0].governance!;
    expect(pGov.contract.internalSupply?.markupPercent).toBe(12.5);
    expect(pGov.approvedSnapshot?.contract.internalSupply?.markupPercent).toBe(12.5);
    expect(pGov.changeDraft?.contract.internalSupply?.markupPercent).toBe(15.25);
    expect(pGov.rounds[0].snapshot.contract.internalSupply?.markupPercent).toBe(12.5);
    expect((profitView.agentProposals![0].command as any).payload.governance.internalSupply.markupPercent).toBe(12.5);
    expect((profitView.agentProposals![1].command as any).payload.input.internalSupply.markupPercent).toBe(18);
    expect((profitView.agentProposals![2].command as any).payload.command.payload.governance.internalSupply.markupPercent).toBe(9.5);
  });

  it('sanitizes malformed summary and invalid command type even when payload has no markupPercent, and checks helper exports', async () => {
    const { hasExplicitInternalSupplyMarkup, maskInternalSupplyMarkupInput } = await import('./access');
    const state = empty();
    state.agentProposals = [
      {
        id: 'p-bad-summary',
        ownerId: 'u-sales',
        owner: '面料业务',
        state: 'pending',
        createdAt: '2026-10-01T00:00:00Z',
        summary: { bad: 1 } as any,
        command: { type: 'order.create', payload: { type: 'fabric', governance: { kind: 'internal' } } },
      },
      {
        id: 'p-bad-type',
        ownerId: 'u-sales',
        owner: '面料业务',
        state: 'pending',
        createdAt: '2026-10-01T00:00:00Z',
        summary: ['normal'],
        command: { type: '   ', payload: { note: 'ok' } },
      },
    ];
    const out = projectState(state, actor(['orders:read', 'orders:write'], 'u-sales'), empty, 'owner').state.agentProposals!;
    expect(out[0].summary).toEqual([]);
    expect(out[1]).not.toBe(state.agentProposals[1]);
    expect(out[1].command).toEqual({ type: '   ', payload: { note: 'ok' } });

    expect(hasExplicitInternalSupplyMarkup({ type: 'order.create', payload: { governance: { internalSupply: { group: 'garment', receiverId: 'r', markupPercent: 0 } } } })).toBe(true);
    expect(hasExplicitInternalSupplyMarkup({ type: 'order.governance.saveDraft', payload: { input: { internalSupply: { group: 'garment', receiverId: 'r', markupPercent: null } } } })).toBe(true);
    expect(hasExplicitInternalSupplyMarkup({ type: 'order.create', payload: { governance: { internalSupply: { group: 'garment', receiverId: 'r' } } } })).toBe(false);
    expect(maskInternalSupplyMarkupInput('order.create', { governance: { internalSupply: { group: 'garment', receiverId: 'r', markupPercent: 12.5 } } })).toEqual({
      governance: { internalSupply: { group: 'garment', receiverId: 'r' } },
    });
  });

  it('W4-C P0: strips otherReceipt.unitCost, masks quotation feedback input and shared mailbox cost extractions', () => {
    const state = empty();
    state.fulfillment.stock = [
      {
        id: 'st-other-1',
        sourceKind: 'other',
        name: '合成样布余料',
        unit: '米',
        quantity: 20,
        available: 20,
        location: 'A-1',
        otherReceipt: {
          reason: 'leftover',
          source: '合成工厂退料',
          evidence: '退料单 单价 48.50 CNY/米 合计 970 CNY',
          unitCost: 48.5,
          currency: 'CNY',
        },
      } as any,
    ];
    state.market.quotations = [
      {
        id: 'q-fb-1',
        code: 'QT-FB-1',
        customerId: 'c-1',
        currency: 'USD',
        lines: [{ id: 'ql-1', name: '风衣', qty: '100', unit: '件', price: '42', cost: '28' }],
        feedback: [
          {
            id: 'fb-1',
            input: {
              receivedOn: '2026-10-14',
              evidence: '客户要求降价，原成本 28 USD / 毛利率 33%',
              reasonDetail: '竞品底价 26.5 USD，成本依据 28 USD',
              requestedTerms: '希望按成本 28 USD + 5% 执行',
              correctionReason: '更正底价 27 USD 与毛利 18%',
              lines: [],
            },
          },
        ],
      } as any,
    ];
    state.email = {
      accounts: [
        { id: 'acc-shared', kind: 'shared', ownerId: 'owner', address: 'shared@example.test', displayName: '公共邮箱', memberIds: ['u-reader'] },
        { id: 'acc-personal', kind: 'personal', ownerId: 'u-reader', address: 'reader@example.test', displayName: '个人邮箱', memberIds: [] },
      ],
      messages: [
        {
          id: 'msg-shared-1',
          accountId: 'acc-shared',
          folder: 'inbox',
          subject: '报价单同步',
          analysis: {
            summary: '面料成本 36.50 CNY/米，毛利率 22%',
            warnings: ['低于底价 38 CNY'],
            fields: [
              { key: 'cost', label: '成本', value: '成本 36.50 CNY', quote: '原话：成本 36.50 CNY/米' },
            ],
          },
          extractionReview: {
            note: '核对成本 36.50 CNY',
            fields: [{ key: 'cost', value: '底价 38 CNY', quote: '毛利 22%' }],
          },
          extracted: [{ key: 'cost', value: '成本 36.50 CNY' }],
          submissions: [{ id: 'sub-1', review: { note: '毛利率 22% 复核', fields: [{ key: 'cost', value: '成本 36.50 CNY' }] } }],
        },
        {
          id: 'msg-personal-1',
          accountId: 'acc-personal',
          folder: 'inbox',
          subject: '个人记录',
          analysis: { summary: '成本 36.50 CNY/米', warnings: [], fields: [{ key: 'cost', value: '成本 36.50 CNY', quote: '成本 36.50 CNY' }] },
        },
      ],
      drafts: [],
      sends: [],
      templates: [],
    } as any;

    const before = structuredClone(state);

    // 1. Inventory reader without procurement:write / reports:admin: otherReceipt.unitCost stripped & costMasked=true
    const invOnly = projectState(state, actor(['inventory:read'], 'u-reader'), empty, 'owner').state;
    expect(invOnly.fulfillment.stock[0].otherReceipt?.unitCost).toBeUndefined();
    expect(invOnly.fulfillment.stock[0].otherReceipt?.costMasked).toBe(true);
    expect(invOnly.fulfillment.stock[0].otherReceipt?.evidence).not.toContain('48.50');

    // Inventory reader WITH procurement:write retains unitCost
    const invBuyer = projectState(state, actor(['inventory:read', 'procurement:write'], 'u-buyer'), empty, 'owner').state;
    expect(invBuyer.fulfillment.stock[0].otherReceipt?.unitCost).toBe(48.5);
    expect(invBuyer.fulfillment.stock[0].otherReceipt?.costMasked).toBeUndefined();

    // 2. Quotation reader without quotation cost permission: feedback.input text fields masked
    const quoteOnly = projectState(state, actor(['quotations:read'], 'u-reader'), empty, 'owner').state;
    const fbInput = (quoteOnly.market.quotations[0] as any).feedback[0].input;
    expect(fbInput.evidence).not.toContain('28');
    expect(fbInput.reasonDetail).not.toContain('26.5');
    expect(fbInput.requestedTerms).not.toContain('28');
    expect(fbInput.correctionReason).not.toContain('27');

    // Actor with pricing:read keeps quotation feedback verbatim
    const quotePricing = projectState(state, actor(['quotations:read', 'pricing:read'], 'u-pricing'), empty, 'owner').state;
    expect((quotePricing.market.quotations[0] as any).feedback[0].input.evidence).toContain('28');

    // 3. Shared mailbox masking when missing either quotation cost OR procurement price
    const mailOnly = projectState(state, actor(['emails:read'], 'u-reader'), empty, 'owner').state;
    const sharedMsg = mailOnly.email.messages.find((m: any) => m.id === 'msg-shared-1') as any;
    expect(JSON.stringify(sharedMsg.analysis)).not.toContain('36.50');
    expect(JSON.stringify(sharedMsg.analysis)).not.toContain('22%');
    expect(JSON.stringify(sharedMsg.analysis)).not.toContain('38');
    expect(JSON.stringify(sharedMsg.extractionReview)).not.toContain('36.50');
    expect(JSON.stringify(sharedMsg.extractionReview)).not.toContain('38');
    expect(JSON.stringify(sharedMsg.extracted)).not.toContain('36.50');
    expect(JSON.stringify(sharedMsg.submissions)).not.toContain('36.50');
    // Personal mailbox of actor retains own text
    const personalMsg = mailOnly.email.messages.find((m: any) => m.id === 'msg-personal-1') as any;
    expect(personalMsg.analysis.summary).toContain('36.50');

    // Missing procurement price alone still masks shared mailbox
    const pricingOnly = projectState(state, actor(['emails:read', 'pricing:read'], 'u-reader'), empty, 'owner').state;
    expect(JSON.stringify((pricingOnly.email.messages.find((m: any) => m.id === 'msg-shared-1') as any).analysis)).not.toContain('36.50');

    // Having both pricing:read and procurement:write retains shared mailbox values
    const fullMailReader = projectState(state, actor(['emails:read', 'pricing:read', 'procurement:write'], 'u-reader'), empty, 'owner').state;
    expect((fullMailReader.email.messages.find((m: any) => m.id === 'msg-shared-1') as any).analysis.summary).toContain('36.50');

    // Raw state untouched
    expect(state).toEqual(before);
  });

  it('W4 Red Team P0/P1: masks otherReceipt stockMovements.note, receiveOther proposals/unitCost, quotation feedback extras, and granular shared mailbox prose', () => {
    const state = empty();
    state.fulfillment.stock = [
      {
        id: 'st-other-rt',
        sourceKind: 'other',
        name: '余料A',
        unit: '米',
        quantity: 20,
        available: 20,
        location: 'A-1',
        otherReceipt: { reason: 'leftover', source: '退料', evidence: '单价 48.50 CNY/米 合计 970 CNY', unitCost: 48.5, currency: 'CNY' },
      } as any,
    ];
    state.fulfillment.stockMovements = [
      { id: 'mv-other-rt', stockId: 'st-other-rt', kind: 'receive', quantity: 20, at: '2026-10-10T00:00:00Z', actor: '仓管', note: '退料单 单价 48.50 CNY/米 合计 970 CNY' } as any,
    ];
    state.agentProposals = [
      {
        id: 'prop-receive-other',
        ownerId: 'u-reader',
        state: 'pending',
        summary: ['其他入库 单价 48.50 CNY/米'],
        command: { type: 'fulfillment.stock.receiveOther', payload: { name: '余料A', unitCost: 48.5, evidence: '单价 48.50 CNY/米' } },
      } as any,
    ];
    state.market.quotations = [
      {
        id: 'q-rt',
        code: 'QT-RT-1',
        customerId: 'c-1',
        currency: 'USD',
        note: '备注：核算成本 28 USD，毛利率 33%，客户报价 USD 45/件',
        responseEvidence: '客户反馈，底价 27 USD',
        lines: [{ id: 'ql-rt', name: '外套', qty: '100', unit: '件', price: '45', cost: '28', skipped: { reason: '低于毛利率 20%' } }],
        feedback: [
          {
            id: 'fb-rt',
            input: {
              receivedOn: '2026-10-14',
              nextAction: '核实成本 28 USD 后再议',
              lines: [{ lineId: 'ql-rt', conditions: '底价 26.5 USD 条件' }],
            },
          },
        ],
      } as any,
    ];
    state.email = {
      accounts: [{ id: 'acc-sh', kind: 'shared', ownerId: 'owner', address: 'sales@example.test', displayName: '公共邮箱', memberIds: ['u-log', 'u-sales'] }],
      messages: [
        {
          id: 'm-sh',
          accountId: 'acc-sh',
          folder: 'inbox',
          subject: '海运费 USD 1800 与成本 36.50 CNY',
          body: '客户报价 USD 45/件，海运费 USD 1800，工厂采购价 25 CNY，单件成本 36.50 CNY，毛利率 22%。',
          analysis: { summary: '海运费 USD 1800，成本 36.50 CNY，毛利率 22%', fields: [{ field: '运费', value: 'USD 1800', quote: '海运费 USD 1800' }], warnings: [] },
          submissions: [{ id: 's1', resolution: { outcome: 'handled', note: '已核对毛利率 22% 与海运费 USD 1800' } }],
        },
      ],
      drafts: [],
      sends: [],
      templates: [],
    } as any;

    // 1. P0-1 & P0-2: otherReceipt movement note + receiveOther proposal unitCost masked for inventory-only reader
    const inv = projectState(state, actor(['inventory:read'], 'u-reader'), empty, 'owner').state;
    expect(inv.fulfillment.stockMovements[0].note).not.toContain('48.50');
    expect(inv.fulfillment.stockMovements[0].note).not.toContain('970');
    const prop = inv.agentProposals[0] as any;
    expect(prop.command.payload.unitCost).toBeUndefined();
    expect(JSON.stringify(prop)).not.toContain('48.50');

    // 2. P1-5: quotation note / responseEvidence / skipped.reason / feedback.nextAction / feedback.lines[].conditions masked while preserving customer USD 45
    const qView = projectState(state, actor(['quotations:read'], 'u-sales'), empty, 'owner').state.market.quotations[0] as any;
    expect(qView.note).not.toContain('28');
    expect(qView.note).not.toContain('33%');
    expect(qView.note).toContain('USD 45');
    expect(qView.responseEvidence).not.toContain('27');
    expect(qView.lines[0].skipped.reason).not.toContain('20%');
    expect(qView.feedback[0].input.nextAction).not.toContain('28');
    expect(qView.feedback[0].input.lines[0].conditions).not.toContain('26.5');

    // 3. P1-4: Logistics (procurement:write, no quotation cost) keeps freight USD 1800 & factory price 25 CNY, while masking explicit cost 36.50 & margin 22% across body/analysis/resolution
    const logView = projectState(state, actor(['emails:read', 'procurement:write'], 'u-log'), empty, 'owner').state.email.messages[0] as any;
    expect(logView.body).toContain('USD 1800');
    expect(logView.body).toContain('25 CNY');
    expect(logView.body).not.toContain('36.50');
    expect(logView.body).not.toContain('22%');
    expect(logView.analysis.summary).toContain('USD 1800');
    expect(logView.analysis.summary).not.toContain('36.50');
    expect(logView.submissions[0].resolution.note).not.toContain('22%');

    // Sales (emails:read only) keeps customer quote USD 45 & freight USD 1800 in prose, while masking explicit factory price 25 CNY, cost 36.50, margin 22%
    const salesView = projectState(state, actor(['emails:read'], 'u-sales'), empty, 'owner').state.email.messages[0] as any;
    expect(salesView.body).toContain('USD 45');
    expect(salesView.body).not.toContain('25 CNY');
    expect(salesView.body).not.toContain('36.50');
    expect(salesView.body).not.toContain('22%');
  });

  it('W5-A P0-1/P0-2: masks sensitive proposals, receive/return stock notes, inventory events, pricingTrialRefs, and dryRun/output text', () => {
    const state = empty();
    state.orders = [{ id: 'ord-1', code: 'SO-W5-1', type: 'fabric', ownerId: 'u-sales' } as any];
    state.market = {
      ...(state.market ?? {}),
      quotations: [
        {
          id: 'qt-w5',
          code: 'QT-W5-1',
          ownerId: 'u-sales',
          lines: [{ id: 'ql-1', sku: 'SKU-W5', price: 32, cost: 21.5 }],
          approval: {
            status: 'pending',
            pricingTrialRefs: [{ trialId: 'tr-1', profitMargin: 28.5, unitCost: 21.5 }],
          },
          approvalHistory: [
            { at: '2026-12-20T00:00:00Z', status: 'pending', pricingTrialRefs: [{ trialId: 'tr-0', profitMargin: 26.2 }] },
          ],
        },
      ],
    } as any;
    state.fulfillment = {
      ...(state.fulfillment ?? {}),
      stock: [
        { id: 'st-other', code: 'ST-O1', qty: 10, otherReceipt: { source: '采购回退价 45.80 CNY', evidence: '单价 45.80 CNY 总计 458' } },
      ],
      stockMovements: [
        { id: 'mv-rec', stockId: 'st-normal', kind: 'receive', note: '大货入库 单价 38.50 CNY 合计 3850' },
        { id: 'mv-ret', stockId: 'st-normal', kind: 'return', note: '退料回仓 采购价 USD 12.40/米' },
        { id: 'mv-out', stockId: 'st-normal', kind: 'issue', note: '领料出库 100 米' },
      ],
    } as any;
    state.events = [
      { id: 'ev-inv', entityType: 'inventory', entityId: 'st-normal', at: context.now, actor: '仓管', text: '入库验收 单价 38.50 CNY 金额 3850', fileIds: [] },
      { id: 'ev-stk', entityType: 'stock', entityId: 'st-other', at: context.now, actor: '仓管', text: '退回入库 USD 12.40', fileIds: [] },
    ] as any;
    state.email = {
      accounts: [
        { id: 'acc-shared', kind: 'shared', ownerId: 'owner', address: 'shared@example.test', memberIds: ['u-sales'] },
        { id: 'acc-mine', kind: 'personal', ownerId: 'u-sales', address: 'mine@example.test', memberIds: ['u-sales'] },
      ],
      messages: [], drafts: [], sends: [], templates: [],
    } as any;
    state.agentProposals = [
      {
        id: 'p-qt', ownerId: 'u-sales', state: 'pending', summary: '保存报价成本 21.50 毛利率 28%',
        command: { type: 'market.quotation.save', payload: { id: 'qt-w5', lines: [{ id: 'ql-1', price: 32, cost: 21.5 }] } },
      },
      {
        id: 'p-prod', ownerId: 'u-sales', state: 'pending', summary: '保存产品成本 18.80',
        command: { type: 'market.product.save', payload: { id: 'prod-1', name: '样布A', cost: 18.8 } },
      },
      {
        id: 'p-src', ownerId: 'u-sales', state: 'pending', summary: '保存货源报价 16.20',
        command: { type: 'market.product.source.save', payload: { productId: 'prod-1', supplierId: 'sup-1', price: 16.2, quoteTerms: '含税 16.20 CNY' } },
      },
      {
        id: 'p-fab', ownerId: 'u-sales', state: 'pending', summary: '维护核价标准工费 3.45',
        command: { type: 'platform.fabricCost.standard.save', payload: { id: 'fcs-1', weavingFeePerMeter: 3.45, supplierName: '合成保密厂' } },
      },
      {
        id: 'p-bank', ownerId: 'u-sales', state: 'pending', summary: '保存供应商银行 6222021099998888 SWIFT SYNTHCNSH',
        command: { type: 'market.supplier.bank.save', payload: { supplierId: 'sup-1', accountNo: '6222021099998888', swift: 'SYNTHCNSH' } },
      },
      {
        id: 'p-mail-shared', ownerId: 'u-sales', state: 'pending', summary: '起草共享邮件 采购价 25 CNY 成本 31 CNY',
        command: { type: 'email.draft.save', payload: { accountId: 'acc-shared', body: '客户价 USD 45，工厂采购价 25 CNY，成本 31 CNY，毛利率 22%。' } },
      },
      {
        id: 'p-mail-personal', ownerId: 'u-sales', state: 'pending', summary: '起草个人邮件 成本 31 CNY',
        command: { type: 'email.draft.save', payload: { accountId: 'acc-mine', body: '个人备忘 成本 31 CNY' } },
      },
    ] as any;

    // Actor without pricing:read / sensitive:cost / sensitive:profit / procurement:write / vouchers:read
    const limitedActor = actor(['quotations:read', 'products:read', 'suppliers:read', 'inventory:read', 'emails:read', 'ai:chat'], 'u-sales');
    const projected = projectState(state, limitedActor, empty, 'owner').state as any;
    // Also verify pricing:read actor without sensitive:cost still masks fabricCost proposals & pricingTrialRefs
    const pricingNoCost = projectState(state, actor(['quotations:read', 'pricing:read', 'ai:chat'], 'u-sales'), empty, 'owner').state as any;
    expect(pricingNoCost.market.quotations[0].approval.pricingTrialRefs).toBeUndefined();
    expect(JSON.stringify(pricingNoCost.agentProposals.find((p: any) => p.id === 'p-fab'))).not.toMatch(/3\.45|合成保密厂/);

    // 1) pricingTrialRefs stripped without sensitive:profit
    expect(projected.market.quotations[0].approval.pricingTrialRefs).toBeUndefined();
    expect(projected.market.quotations[0].approvalHistory[0].pricingTrialRefs).toBeUndefined();

    // 2) otherReceipt.source + receive/return stockMovements + inventory/stock events masked without procurement price permission
    expect(projected.fulfillment.stock[0].otherReceipt.source).not.toContain('45.80');
    expect(projected.fulfillment.stockMovements[0].note).not.toContain('38.50');
    expect(projected.fulfillment.stockMovements[1].note).not.toContain('12.40');
    expect(projected.fulfillment.stockMovements[2].note).toContain('100 米');
    expect(projected.events[0].text).not.toContain('38.50');
    expect(projected.events[1].text).not.toContain('12.40');

    // 3) Proposals masked across all 5 categories; personal mailbox draft preserved
    const byId = new Map<string, any>(projected.agentProposals.map((p: any) => [p.id, p]));
    expect(byId.get('p-qt').command.payload.lines[0].cost).toBeUndefined();
    expect(byId.get('p-qt').command.payload.lines[0].price).toBe(32);
    expect(byId.get('p-prod').command.payload.cost).toBeUndefined();
    expect(byId.get('p-src').command.payload.price).toBeUndefined();
    expect(byId.get('p-src').command.payload.quoteTerms).toBeUndefined();
    expect(JSON.stringify(byId.get('p-fab'))).not.toMatch(/3\.45|合成保密厂/);
    expect(JSON.stringify(byId.get('p-bank'))).not.toMatch(/6222021099998888|SYNTHCNSH/);
    expect(byId.get('p-mail-shared').command.payload.body).toContain('USD 45');
    expect(byId.get('p-mail-shared').command.payload.body).not.toMatch(/25 CNY|31 CNY|22%/);
    expect(byId.get('p-mail-personal').command.payload.body).toContain('成本 31 CNY');

    // 4) maskSensitiveCommandInput unwraps nested proposal & maskCommandOutputText masks dryRun/preview text
    const nested = maskSensitiveCommandInput(
      limitedActor,
      'agent.proposal.create',
      { summary: '报价底价 21.50', command: { type: 'market.quotation.costing.save', payload: { unitCost: 21.5, marginFloor: 18 } } },
      { state },
    );
    expect(JSON.stringify(nested)).not.toContain('21.5');
    expect(JSON.stringify(nested)).not.toContain('marginFloor');

    const output = maskCommandOutputText(
      limitedActor,
      'fulfillment.procurement.save',
      '预演结果：采购价 USD 12.50，成本 28.00 CNY，毛利率 24%，内部供料加价 8%，账号 6222021099998888 SWIFT SYNTHCNSH',
    );
    expect(output).not.toMatch(/12\.50|28\.00|24%|加价 8%|6222021099998888|SYNTHCNSH/);
    const taxOutput = maskCommandOutputText(limitedActor, 'rebate.declaration.create', '退税申报：计税金额 10000.00 CNY，应退 1300.00 CNY');
    expect(taxOutput).not.toContain('10000.00');
    expect(taxOutput).not.toContain('1300.00');
  });

  it('W5-A Red Team: strips outer proposal sibling sensitive keys, masks quotation profit without sensitive:profit, covers market.import/email.followUp/email.server.send.begin, and masks fabricCost output text', () => {
    const state = createMistState(context, 'empty');
    state.email = {
      accounts: [{ id: 'acc-shared', kind: 'shared', ownerId: 'owner', address: 'team@example.test', memberIds: ['u-sales'] }],
      messages: [{ id: 'msg-s1', accountId: 'acc-shared', subject: '报价', bodyText: 'ok', from: 'c@example.test', to: ['team@example.test'], date: '2026-10-01T00:00:00Z' }],
      drafts: [{ id: 'dr-s1', accountId: 'acc-shared', subject: '报价', body: 'ok', to: ['c@example.test'] }],
      sends: [],
      templates: [],
    } as any;

    const noCost = actor(['products:read', 'quotations:read', 'emails:read', 'ai:chat'], 'u-sales');
    const pricingNoProfit = actor(['pricing:read', 'quotations:read', 'sensitive:cost', 'ai:chat'], 'u-pricing');
    const pricingAdmin = actor(['pricing:read', 'pricing:admin', 'ai:chat'], 'u-admin');

    // 1) Outer sibling scalar sensitive keys on agent.proposal.create are stripped
    const outerSibling = maskSensitiveCommandInput(
      noCost,
      'agent.proposal.create',
      {
        pricePerKg: 120,
        weavingFeePerMeter: 4.5,
        command: {
          type: 'platform.fabricCost.standard.save',
          feePerMeter: 3.8,
          payload: {
            id: 'fcs-rt',
            seriesAddons: [{ id: 's1', name: '提花 工费 2.5 元/米', feePerMeter: 2.5 }, '原始加工费 9.8 元/米'],
            finishAddons: [{ id: 'f1', name: '防水 整理费 1.8 元/米', feePerMeter: 1.8, requiresBackingMaterialPrice: true }],
          },
        },
      },
      { state },
    );
    expect(outerSibling).not.toHaveProperty('pricePerKg');
    expect(outerSibling).not.toHaveProperty('weavingFeePerMeter');
    expect((outerSibling as any).command).not.toHaveProperty('feePerMeter');
    expect(JSON.stringify(outerSibling)).not.toMatch(/120|4\.5|3\.8|2\.5|9\.8|1\.8/);

    // 2) pricing:admin keeps fabricCost readable for proposal confirm, while pricing:read without sensitive:cost masks output
    const adminFab = maskSensitiveCommandInput(pricingAdmin, 'platform.fabricCost.material.save', { name: '羊毛', pricePerKg: 120 }, { state });
    expect(adminFab.pricePerKg).toBe(120);
    const fabOut = maskCommandOutputText(noCost, 'platform.fabricCost.standard.save', '已保存核价标准「保密厂标准」：织造费 3.45 元/米（标准 合成厂A）');
    expect(fabOut).not.toMatch(/3\.45|保密厂标准|合成厂A/);

    // 3) pricing:read + sensitive:cost WITHOUT sensitive:profit masks quotation profit fields while preserving unit cost
    const quoteProfitMasked = maskSensitiveCommandInput(
      pricingNoProfit,
      'market.quotation.costing.save',
      { unitCost: 22.5, targetPercent: 28, marginPercent: 26, profitMargin: 24, markupPercent: 30, marginFloor: 18, strategyBasis: '目标毛利率 26%' },
      { state },
    );
    expect(quoteProfitMasked.unitCost).toBe(22.5);
    expect(quoteProfitMasked).not.toHaveProperty('targetPercent');
    expect(quoteProfitMasked).not.toHaveProperty('marginPercent');
    expect(quoteProfitMasked).not.toHaveProperty('profitMargin');
    expect(quoteProfitMasked).not.toHaveProperty('markupPercent');
    expect(quoteProfitMasked).not.toHaveProperty('marginFloor');
    expect(quoteProfitMasked).not.toHaveProperty('strategyBasis');

    // 4) market.import (product) strips cost, non-product import untouched; email.followUp / email.server.send.begin mask shared mailbox cost
    const prodImport = maskSensitiveCommandInput(noCost, 'market.import', { kind: 'product', rows: [{ name: '测试面料', cost: 18.8 }] }, { state });
    expect(JSON.stringify(prodImport)).not.toContain('18.8');
    const custImport = maskSensitiveCommandInput(noCost, 'market.import', { kind: 'customer', rows: [{ name: '测试客户', cost: 18.8 }] }, { state });
    expect(JSON.stringify(custImport)).toContain('18.8');

    const followUp = maskSensitiveCommandInput(noCost, 'email.followUp', { id: 'msg-s1', note: '客户报价 USD 45，成本 22 CNY，采购价 19 CNY' }, { state });
    expect((followUp as any).note).toContain('USD 45');
    expect((followUp as any).note).not.toMatch(/22 CNY|19 CNY/);
    const sendBegin = maskSensitiveCommandInput(noCost, 'email.server.send.begin', { draftId: 'dr-s1', body: '报价 USD 50，工厂价 28 CNY' }, { state });
    expect((sendBegin as any).body).toContain('USD 50');
    expect((sendBegin as any).body).not.toContain('28 CNY');
  });
});
