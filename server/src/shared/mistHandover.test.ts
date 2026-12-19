import {describe,it,expect} from 'vitest';
import {applyMistCommand,createMistState,mistCommandPermission,type MistContext,type MistCommand,type MistState} from './mistWorkspace';
import {customerHandovers,accountHandoverBlockers} from './mistHandover';
import {accountOwnedObjects} from './mistAccounts';
import {assertOrderApproved} from './mistOrderGovernance';

function fixture(){
  let id=0;const ctx={id:()=>`ho-${++id}`,now:'2026-10-18T02:00:00Z',actorId:'demo-sales',actorName:'顾言',members:[{id:'demo-sales',name:'顾言',active:true,groups:['garment']},{id:'demo-buyer',name:'沈禾',active:true,groups:['garment']},{id:'demo-new',name:'林舟',active:true,groups:['garment']},{id:'gone',name:'已离职',active:false,groups:[]}]} as unknown as MistContext;
  let state=createMistState(ctx,'demo');
  const run=(payload:Record<string,unknown>)=>{const r=applyMistCommand(state,{type:'handover.customer',payload} as MistCommand,ctx);state=r.state;return r.result as {id:string};};
  const command=(cmd:MistCommand)=>{const r=applyMistCommand(state,cmd,ctx);state=r.state;return r.result as {id:string};};
  return {run,command,get state(){return state as MistState;}};
}
const order=(s:MistState,code:string)=>s.orders.find(o=>o.code===code)!;

describe('客户在手业务交接',()=>{
  it('主管把客户连同勾选的订单、商机交给新负责人，改派原负责人的待办并给新负责人生成接手待办',()=>{
    const f=fixture();
    expect(mistCommandPermission({type:'handover.customer',payload:{}} as MistCommand)).toBe('relations:admin');
    const base={customerId:'customer-1',toUserId:'demo-new',reason:'沈禾调岗至面料组，Northwind 由林舟接手'};
    expect(()=>f.run({...base,toUserId:'gone'})).toThrow('账号已停用');
    expect(()=>f.run({...base,toUserId:'nobody'})).toThrow('须为本公司的成员账号');
    expect(()=>f.run({...base,reason:' '})).toThrow('交接原因');
    expect(()=>f.run({...base,orderIds:[order(f.state,'SO-G-2026-018').id]})).toThrow('不属于该客户');
    // The shared demo seed no longer gives customer-1 an open opportunity; create this case's own via the real commands.
    const oppId=f.command({type:'crm.opportunity.save',payload:{input:{customerId:'customer-1',ownerId:'demo-sales',title:'AW27 大衣与马甲补单',domain:'garment',amount:'75700.00',currency:'USD',expectedDate:'2026-11-07',note:'',devIds:[],quotationIds:[],orderIds:[]}}} as unknown as MistCommand).id;
    f.command({type:'crm.followUp.save',payload:{customerId:'customer-1',method:'meeting',content:'确认补单意向',at:'2026-10-17T08:00:00Z',nextDate:'2026-10-21',link:{kind:'opportunity',id:oppId}}} as unknown as MistCommand);
    const opp=f.state.crm.opportunities.find(o=>o.id===oppId)!;
    const followUp=f.state.tasks.find(t=>!t.done&&t.kind==='crm-follow-up'&&t.target?.id==='customer-1')!;
    expect(followUp).toBeDefined();
    f.run({...base,orderIds:[order(f.state,'SO-G-2026-017').id,order(f.state,'SO-G-2026-009').id],opportunityIds:[opp.id]});
    const s=f.state, c=s.customers.find(x=>x.id==='customer-1')!;
    expect(c).toMatchObject({ownerId:'demo-new',owner:'林舟'});
    expect([order(s,'SO-G-2026-017'),order(s,'SO-G-2026-009')].map(o=>[o.ownerId,o.owner])).toEqual([['demo-new','林舟'],['demo-new','林舟']]);
    expect(s.crm.opportunities.find(o=>o.id===opp.id)).toMatchObject({ownerId:'demo-new',owner:'林舟'});
    expect(s.tasks.find(t=>t.id===followUp.id)!.assigneeIds).toEqual(['demo-new']);
    expect(customerHandovers(c)).toEqual([expect.objectContaining({fromId:'demo-buyer',from:'沈禾',toId:'demo-new',to:'林舟',orders:['SO-G-2026-017','SO-G-2026-009'],opportunities:[opp.title],tasks:1})]);
    expect(s.tasks[0]).toMatchObject({kind:'customer-handover',assigneeIds:['demo-new'],due:'2026-10-21',done:false});
    const relation=s.market.relations.find(r=>r.customerId==='customer-1')!;
    expect(s.tasks[0].target).toEqual({view:'relations',id:relation.id});
    expect(s.events.some(e=>e.entityId===relation.id&&e.text.startsWith('客户交接：沈禾→林舟；订单 2 张'))).toBe(true);
    expect(s.events.some(e=>e.entityType==='order'&&e.entityId===order(s,'SO-G-2026-009').id&&e.text.includes('负责人：顾言→林舟'))).toBe(true);
    expect(()=>f.run({...base,orderIds:[order(s,'SO-G-2026-017').id]})).toThrow('林舟 已是该客户及所选业务的负责人');
  });
  it('未勾选的订单保留原负责人；审批中的订单不能交接',()=>{
    const f=fixture();
    f.run({customerId:'customer-0',toUserId:'demo-buyer',reason:'顾言休假两周，由沈禾代管',orderIds:[order(f.state,'SO-G-2026-018').id]});
    expect(order(f.state,'SO-G-2026-018').ownerId).toBe('demo-buyer');
    expect(order(f.state,'SO-G-2026-015').ownerId).toBe('demo-sales');
    const o=order(f.state,'SO-G-2026-015') as any;o.governance={...o.governance,status:'pending'};
    expect(()=>f.run({customerId:'customer-0',toUserId:'demo-new',reason:'再交接',orderIds:[o.id]})).toThrow('审批中，审批完成后再交接');
  });
});

describe('成员按账号整体交接',()=>{
  function accountFixture(groups:string[]=['garment','fabric']){
    let id=0;const ctx={id:()=>`ah-${++id}`,now:'2026-10-18T02:00:00Z',actorId:'owner',actorName:'所有者',members:[{id:'demo-sales',name:'顾言',active:true,groups:['garment']},{id:'demo-new',name:'林舟',active:true,groups},{id:'gone',name:'已离职',active:false,groups:[]}]} as unknown as MistContext;
    let state=createMistState(ctx,'demo');
    const run=(payload:Record<string,unknown>)=>{const r=applyMistCommand(state,{type:'handover.account',payload} as MistCommand,ctx);state=r.state;return r.result as {id:string};};
    return {run,get state(){return state as MistState;}};
  }
  it('只由所有者办理；须指定在用成员并写原因',()=>{
    expect(mistCommandPermission({type:'handover.account',payload:{}} as MistCommand)).toBeNull();
    const f=accountFixture();
    expect(()=>f.run({fromUserId:'demo-buyer',toUserId:'gone',reason:'离职'})).toThrow('账号已停用');
    expect(()=>f.run({fromUserId:'demo-new',toUserId:'demo-new',reason:'离职'})).toThrow('不能与原负责人相同');
    expect(()=>f.run({fromUserId:'demo-buyer',toUserId:'demo-new',reason:''})).toThrow('交接原因');
    expect(()=>f.run({fromUserId:'nobody-owns',toUserId:'demo-new',reason:'离职'})).toThrow('无需交接');
  });
  it('把原账号名下客户、订单、开发、寻样、商机、供应商经手与未完成待办一次交给新负责人，并留记录与接手待办',async()=>{
    const {accountOwnedObjects}=await import('./mistAccounts');
    const {accountHandovers,accountOwners}=await import('./mistHandover');
    const f=accountFixture();
    for(const o of f.state.orders)if(o.ownerId==='demo-buyer'&&o.governance)o.governance.status='approved' as any;
    const before=accountOwnedObjects(f.state,'demo-buyer'),openRisks=(f.state.platform?.risks||[]).filter(r=>r.state!=='Resolved'&&r.ownerId==='demo-buyer'),tasks=f.state.tasks.filter(t=>!t.done&&t.assigneeIds.includes('demo-buyer')).map(t=>t.id);
    expect(before.length).toBeGreaterThan(0);
    expect(accountOwners(f.state).find(a=>a.id==='demo-buyer')).toMatchObject({name:'沈禾',count:before.length+openRisks.length});
    f.run({fromUserId:'demo-buyer',toUserId:'demo-new',reason:'沈禾离职，全部业务由林舟接手'});
    const s=f.state;
    expect(accountOwnedObjects(s,'demo-buyer')).toEqual([]);
    expect(accountOwnedObjects(s,'demo-new').length).toBeGreaterThanOrEqual(before.length);
    expect((s.platform?.risks||[]).filter(r=>r.state!=='Resolved'&&r.ownerId==='demo-buyer')).toEqual([]);
    for(const r of openRisks)expect(s.platform?.risks.find(x=>x.id===r.id)).toMatchObject({ownerId:'demo-new',owner:'林舟'});
    for(const id of tasks)expect(s.tasks.find(t=>t.id===id)!.assigneeIds).toContain('demo-new');
    expect(s.tasks.some(t=>!t.done&&t.assigneeIds.includes('demo-buyer'))).toBe(false);
    const record=accountHandovers(s)[0];
    expect(record).toMatchObject({fromId:'demo-buyer',from:'沈禾',toId:'demo-new',to:'林舟',tasks:tasks.length});
    expect(record.objects).toHaveLength(before.length+openRisks.length);
    expect(s.tasks[0]).toMatchObject({kind:'account-handover',assigneeIds:['demo-new'],due:'2026-10-21'});
    expect(s.events.some(e=>e.entityType==='workspace'&&e.text.startsWith('成员交接：沈禾→林舟'))).toBe(true);
  });
  it('审批中的订单与新负责人不在对应业务组的供应商经手会阻止交接，且不改动任何数据',()=>{
    const f=accountFixture([]);
    const s0=structuredClone(f.state);
    const supplier=f.state.market.suppliers.find(x=>Object.values(x.handlers||{}).some(h=>h?.id==='demo-buyer'));
    const pending=f.state.orders.find(o=>o.ownerId==='demo-buyer'&&o.governance?.status==='pending');
    expect(supplier||pending).toBeTruthy();
    // P4：业务员通用，供应商经手不再按业务组阻断；仅审批中的订单阻止交接。
    if(pending){expect(()=>f.run({fromUserId:'demo-buyer',toUserId:'demo-new',reason:'离职'})).toThrow('审批中');expect(f.state).toEqual(s0);}
    else expect(accountHandoverBlockers(f.state,'demo-buyer',{id:'demo-new',name:'林舟',groups:[]})).toEqual([]);
  });
});

it('locks customer and whole-account handover throughout cancellation review without changing records',()=>{
 const f=fixture(),o=order(f.state,'SO-G-2026-015') as any;o.governance={...o.governance,status:'approved',cancellation:{id:'cancel-1',status:'pending',requesterId:'demo-sales',reviewerIds:['leader']}};
 const before=JSON.stringify(f.state);
 expect(()=>f.run({customerId:'customer-0',toUserId:'demo-new',reason:'调岗',orderIds:[o.id]})).toThrow('审批中，审批完成后再交接');
 expect(accountHandoverBlockers(f.state,o.ownerId)).toContain(`订单 ${o.code} 审批中，审批完成后再交接`);
 expect(JSON.stringify(f.state)).toBe(before);
 o.governance.cancellation.status='rejected';expect(accountHandoverBlockers(f.state,o.ownerId)).not.toContain(`订单 ${o.code} 审批中，审批完成后再交接`);
});

it('only reassigns pending tasks of selected business and the customer relation, not other business carrying the same customerId',()=>{
 const f=fixture(),customer=f.state.customers.find(row=>row.id==='customer-1')!,selected=order(f.state,'SO-G-2026-009'),other=order(f.state,'SO-G-2026-017');
 const relation=f.state.market.relations.find(row=>row.customerId===customer.id)!;
 const task=(id:string,target:NonNullable<MistState['tasks'][number]['target']>,done=false)=>({id,title:id,due:'2026-10-20',done,kind:'handover-test',target,assigneeIds:[customer.ownerId,'demo-new']});
 f.state.tasks.push(task('selected',{view:'orders/detail',id:selected.id,customerId:customer.id}),task('unselected',{view:'orders/detail',id:other.id,customerId:customer.id}),task('relation',{view:'relations',id:relation.id}),task('done',{view:'crm',id:customer.id},true),task('customer-only',{view:'crm',customerId:customer.id}));
 const before=structuredClone(f.state);
 f.run({customerId:customer.id,toUserId:'demo-new',reason:'调岗',orderIds:[selected.id]});
 for(const id of ['selected','relation','customer-only'])expect(f.state.tasks.find(row=>row.id===id)?.assigneeIds,id).toEqual(['demo-new']);
 for(const id of ['unselected','done'])expect(f.state.tasks.find(row=>row.id===id),id).toEqual(before.tasks.find(row=>row.id===id));
 expect(order(f.state,other.code)).toEqual(before.orders.find(row=>row.id===other.id));
 expect(customerHandovers(f.state.customers.find(row=>row.id===customer.id)!)[0].tasks).toBe(3);
});

it.each(['foreign-company-user','gone'])('rejects invalid customer handover recipient %s without modifying any records',toUserId=>{
 const f=fixture(),before=structuredClone(f.state);
 expect(()=>f.run({customerId:'customer-1',toUserId,reason:'离职',orderIds:[order(f.state,'SO-G-2026-009').id]})).toThrow();
 expect(f.state).toEqual(before);
});

it('moves selected old orders to the existing customer owner without changing commercial facts or unrelated tasks',()=>{
 const f=fixture(),customer=f.state.customers.find(row=>row.id==='customer-1')!,selected=order(f.state,'SO-G-2026-009'),other=order(f.state,'SO-G-2026-017');expect(selected.ownerId).not.toBe(customer.ownerId);
 f.state.tasks.push({id:'old-order-task',title:'核对原单',due:'2026-10-20',done:false,kind:'order',target:{view:'orders/detail',id:selected.id},assigneeIds:[selected.ownerId]},{id:'other-order-task',title:'另一原单',due:'2026-10-20',done:false,kind:'order',target:{view:'orders/detail',id:other.id},assigneeIds:['demo-sales']});const before=structuredClone(f.state),ownerId=customer.ownerId;
 f.run({customerId:customer.id,toUserId:ownerId,reason:'在手订单由现客户负责人接续',orderIds:[selected.id]});const after=order(f.state,selected.code);expect(after).toEqual({...before.orders.find(row=>row.id===selected.id),ownerId,owner:customer.owner});expect(f.state.customers.find(row=>row.id===customer.id)?.ownerId).toBe(ownerId);expect(order(f.state,other.code)).toEqual(before.orders.find(row=>row.id===other.id));expect(f.state.orderLines).toEqual(before.orderLines);expect(f.state.fulfillment).toEqual(before.fulfillment);expect(f.state.invoices).toEqual(before.invoices);expect(f.state.payments).toEqual(before.payments);expect(f.state.tasks.find(row=>row.id==='old-order-task')?.assigneeIds).toEqual([ownerId]);expect(f.state.tasks.find(row=>row.id==='other-order-task')).toEqual(before.tasks.find(row=>row.id==='other-order-task'));expect(f.state.events.some(row=>row.text.startsWith('在手业务交接给 '+customer.owner))).toBe(true);
});

it('hands the internal fabric receiver over with the account so the fabric can still be issued', () => {
  let id = 0;
  const ctx = { id: () => `ir-${++id}`, now: '2026-10-18T02:00:00Z', actorId: 'owner', actorName: '所有者', members: [{ id: 'demo-new', name: '林舟', active: true, groups: ['garment', 'fabric'] }] } as unknown as MistContext;
  let state = createMistState(ctx, 'demo');
  const supplied = state.orders.find(o => o.governance?.contract.internalSupply);
  expect(supplied).toBeTruthy();
  const fromId = supplied!.governance!.contract.internalSupply!.receiverId;
  expect(supplied!.governance!.approvedSnapshot).toBeTruthy();
  for (const o of state.orders) if (o.governance && o.ownerId === fromId && o.governance.status === 'pending') o.governance.status = 'approved' as any;
  expect(accountOwnedObjects(state, fromId).some(o => o.kind === 'internalReceiver' && o.id === supplied!.id)).toBe(true);
  state = applyMistCommand(state, { type: 'handover.account', payload: { fromUserId: fromId, toUserId: 'demo-new', reason: '离职交接' } } as MistCommand, ctx).state as MistState;
  const after = state.orders.find(o => o.id === supplied!.id)!;
  expect(after.governance!.contract.internalSupply!.receiverId).toBe('demo-new');
  expect(after.governance!.contract.receiver).toBe('成衣 / 林舟');
  expect(accountOwnedObjects(state, fromId).some(o => o.kind === 'internalReceiver')).toBe(false);
  // Still approved for fulfilment: the approved snapshot carries the same receiver.
  expect(after.governance!.approvedSnapshot!.contract.internalSupply!.receiverId).toBe('demo-new');
  expect(() => assertOrderApproved(state, after.id)).not.toThrow();
});

it('hands over shared mailbox ownership on account handover and updates memberIds cleanly', async () => {
  const { accountOwners } = await import('./mistHandover');
  let id = 0;
  const ctx = {
    id: () => `mb-ho-${++id}`, now: '2026-10-18T02:00:00Z', actorId: 'owner', actorName: '所有者',
    members: [
      { id: 'departing', name: '离职员工', active: true, groups: ['garment'] },
      { id: 'successor', name: '接任主管', active: true, groups: ['garment'] },
      { id: 'teammate', name: '团队成员', active: true, groups: ['garment'] },
    ],
  } as unknown as MistContext;
  let state = createMistState(ctx, 'empty');
  state.members = [{ userId: 'departing', name: '离职员工' }, { userId: 'successor', name: '接任主管' }, { userId: 'teammate', name: '团队成员' }];
  state.email.accounts.push({
    id: 'shared-1', address: 'orders@company.test', displayName: '订单公共邮箱', kind: 'shared',
    ownerId: 'departing', ownerName: '离职员工', memberIds: ['successor', 'teammate'], memberNames: ['接任主管', '团队成员'],
    aliases: [], signature: '', connection: 'connected', lastSyncAt: null, failedFolders: [], example: false, credentialSet: true,
  });
  expect(accountOwners(state)).toContainEqual({ id: 'departing', name: '离职员工', count: 1 });
  state = applyMistCommand(state, { type: 'handover.account', payload: { fromUserId: 'departing', toUserId: 'successor', reason: '员工离职，交接共享邮箱' } } as MistCommand, ctx).state as MistState;
  const mailbox = state.email.accounts.find(a => a.id === 'shared-1')!;
  expect(mailbox.ownerId).toBe('successor');
  expect(mailbox.ownerName).toBe('接任主管');
  expect(mailbox.memberIds).toEqual(['teammate']);
  expect(mailbox.memberNames).toEqual(['团队成员']);
  expect(state.events.some(e => e.entityType === 'email' && e.entityId === 'shared-1' && e.text.includes('共享邮箱管理权：离职员工→接任主管'))).toBe(true);
});

it('handover.account transfers open risks, fabric cost snapshots, open/uninvoiced sample requests, and planned shipping plans without mutating closed history', async () => {
  const { accountHandovers, accountOwners } = await import('./mistHandover');
  let id = 0;
  const ctx = {
    id: () => `w32-ah-${++id}`, now: '2026-10-18T02:00:00Z', actorId: 'owner', actorName: '所有者',
    members: [
      { id: 'departing', name: '离职业务', active: true, groups: ['garment', 'fabric'] },
      { id: 'successor', name: '接手业务', active: true, groups: ['garment', 'fabric'] },
      { id: 'other', name: '其他同事', active: true, groups: ['fabric'] },
    ],
  } as unknown as MistContext;
  let state = createMistState(ctx, 'empty');
  state.customers.push({ id: 'cust-1', code: 'C01', name: 'Acme', country: '', city: '', industry: '', owner: '其他同事', ownerId: 'other', grade: '', currency: 'USD', terms: '', incoterm: '', categories: '', creditLimit: 0, since: '' });
  state.invoices.push(
    { id: 'inv-active', code: 'INV-SR-1', orderId: '', order: 'SR-004', customer: 'Acme', customerId: 'cust-1', due: '2026-11-01', amount: 80, open: 80, currency: 'USD', financeStatus: 'confirmed', sampleRequestId: 'sr-invoiced' } as any,
    { id: 'inv-voided', code: 'INV-SR-VOID', orderId: '', order: 'SR-005', customer: 'Acme', customerId: 'cust-1', due: '2026-11-01', amount: 60, open: 0, currency: 'USD', financeStatus: 'confirmed', voidedAt: '2026-10-17T00:00:00Z', sampleRequestId: 'sr-voided-inv' } as any,
  );
  state.platform.risks.push(
    { id: 'risk-open', orderId: '', title: '未关闭授信风险', level: 'warning', basis: '超额', owner: '离职业务', ownerId: 'departing', state: 'InProgress', resolution: '', createdAt: '2026-10-10T00:00:00Z', source: { kind: 'customer', id: 'cust-1', label: 'Acme' } },
    { id: 'risk-closed', orderId: '', title: '已关闭历史风险', level: 'warning', basis: '已结', owner: '离职业务', ownerId: 'departing', state: 'Resolved', resolution: '已付清', createdAt: '2026-10-01T00:00:00Z', closedAt: '2026-10-05T00:00:00Z', closedBy: '离职业务', source: { kind: 'customer', id: 'cust-1', label: 'Acme' } },
  );
  state.platform.fabricCostSnapshots = [
    { id: 'fc-1', code: 'FC-2026-001', standardId: 'std-1', standardName: '华盛标准', standardVersion: 1, fabricName: '精纺羊毛呢', input: {} as any, result: {} as any, createdAt: '2026-10-12T00:00:00Z', createdBy: '离职业务', createdById: 'departing' },
    { id: 'fc-other', code: 'FC-2026-002', standardId: 'std-1', standardName: '华盛标准', standardVersion: 1, fabricName: '他人面料', input: {} as any, result: {} as any, createdAt: '2026-10-12T00:00:00Z', createdBy: '其他同事', createdById: 'other' },
  ];
  state.sampleRequests = [
    { id: 'sr-open', code: 'SR-2026-001', customerId: 'cust-1', customer: 'Acme', description: '大衣头样', quantity: 2, unit: '件', recipient: 'Bob', address: 'NYC', neededBy: '2026-10-25', note: '', fee: { amount: 120, currency: 'USD' }, state: 'open', requesterId: 'departing', requester: '离职业务', createdAt: '2026-10-10T00:00:00Z', shipments: [] },
    { id: 'sr-sent-uninvoiced', code: 'SR-2026-002', customerId: 'cust-1', customer: 'Acme', description: '收费未开票样', quantity: 1, unit: '件', recipient: 'Bob', address: 'NYC', neededBy: '2026-10-25', note: '', fee: { amount: 90, currency: 'USD' }, state: 'sent', requesterId: 'departing', requester: '离职业务', createdAt: '2026-10-10T00:00:00Z', shipments: [] },
    { id: 'sr-voided-inv', code: 'SR-2026-005', customerId: 'cust-1', customer: 'Acme', description: '原票已作废待重开', quantity: 1, unit: '件', recipient: 'Bob', address: 'NYC', neededBy: '2026-10-25', note: '', fee: { amount: 60, currency: 'USD', invoiceId: 'inv-voided', invoiceCode: 'INV-SR-VOID' }, state: 'sent', requesterId: 'departing', requester: '离职业务', createdAt: '2026-10-10T00:00:00Z', shipments: [] },
    { id: 'sr-cancelled', code: 'SR-2026-003', customerId: 'cust-1', customer: 'Acme', description: '已取消样', quantity: 1, unit: '件', recipient: 'Bob', address: 'NYC', neededBy: '2026-10-25', note: '', state: 'cancelled', requesterId: 'departing', requester: '离职业务', createdAt: '2026-10-10T00:00:00Z', shipments: [] },
    { id: 'sr-free-sent', code: 'SR-2026-006', customerId: 'cust-1', customer: 'Acme', description: '免费已寄出样', quantity: 1, unit: '件', recipient: 'Bob', address: 'NYC', neededBy: '2026-10-25', note: '', state: 'sent', requesterId: 'departing', requester: '离职业务', createdAt: '2026-10-10T00:00:00Z', shipments: [] },
    { id: 'sr-invoiced', code: 'SR-2026-004', customerId: 'cust-1', customer: 'Acme', description: '收费已开票闭环样', quantity: 1, unit: '件', recipient: 'Bob', address: 'NYC', neededBy: '2026-10-25', note: '', fee: { amount: 80, currency: 'USD', invoiceId: 'inv-active', invoiceCode: 'INV-SR-1' }, state: 'sent', requesterId: 'departing', requester: '离职业务', createdAt: '2026-10-10T00:00:00Z', shipments: [] },
  ];
  state.fulfillment.samples.push({ id: 'smp-1', code: 'SMP-001', name: '大衣样衣', category: '成衣', form: '成衣样', unit: '件', quantity: 5, available: 5, location: '版房', size: 'M', color: '黑', source: { kind: 'manual', description: '版房现货' }, fileIds: [], note: '', createdAt: '2026-10-01T00:00:00Z' } as any);
  state.fulfillment.shippingPlans = [
    { id: 'sp-planned', code: 'SPL-202610-001', customerId: 'cust-1', customer: 'Acme', domain: 'garment', targetDate: '2026-11-10', lines: [], state: 'planned', ownerId: 'departing', ownerName: '离职业务', createdAt: '2026-10-10T00:00:00Z', updatedAt: '2026-10-10T00:00:00Z' },
    { id: 'sp-converted', code: 'SPL-202610-002', customerId: 'cust-1', customer: 'Acme', domain: 'garment', targetDate: '2026-11-01', lines: [], state: 'converted', shipmentId: 'shp-1', ownerId: 'departing', ownerName: '离职业务', createdAt: '2026-10-05T00:00:00Z', updatedAt: '2026-10-06T00:00:00Z' },
    { id: 'sp-cancelled', code: 'SPL-202610-003', customerId: 'cust-1', customer: 'Acme', domain: 'garment', targetDate: '2026-11-05', lines: [], state: 'cancelled', ownerId: 'departing', ownerName: '离职业务', createdAt: '2026-10-05T00:00:00Z', updatedAt: '2026-10-06T00:00:00Z' },
  ];

  // 1 未关闭风险 + 1 核价快照 + 3 未结索样（open / 收费未开票 / 原票作废待重开）+ 1 计划中出运计划 = 6
  expect(accountOwners(state).find(a => a.id === 'departing')).toEqual({ id: 'departing', name: '离职业务', count: 6 });

  state = applyMistCommand(state, { type: 'handover.account', payload: { fromUserId: 'departing', toUserId: 'successor', reason: '离职全量交接' } } as MistCommand, ctx).state as MistState;

  expect(state.platform.risks.find(r => r.id === 'risk-open')).toMatchObject({ ownerId: 'successor', owner: '接手业务' });
  expect(state.platform.risks.find(r => r.id === 'risk-closed')).toMatchObject({ ownerId: 'departing', owner: '离职业务' });
  expect(state.platform.fabricCostSnapshots!.find(s => s.id === 'fc-1')).toMatchObject({ createdById: 'successor', createdBy: '接手业务' });
  expect(state.platform.fabricCostSnapshots!.find(s => s.id === 'fc-other')).toMatchObject({ createdById: 'other', createdBy: '其他同事' });
  for (const srId of ['sr-open', 'sr-sent-uninvoiced', 'sr-voided-inv']) {
    expect(state.sampleRequests!.find(r => r.id === srId)).toMatchObject({ requesterId: 'successor', requester: '接手业务' });
  }
  for (const srId of ['sr-cancelled', 'sr-free-sent', 'sr-invoiced']) {
    expect(state.sampleRequests!.find(r => r.id === srId)).toMatchObject({ requesterId: 'departing', requester: '离职业务' });
  }
  expect(state.fulfillment.shippingPlans!.find(p => p.id === 'sp-planned')).toMatchObject({ ownerId: 'successor', ownerName: '接手业务' });
  expect(state.fulfillment.shippingPlans!.find(p => p.id === 'sp-converted')).toMatchObject({ ownerId: 'departing', ownerName: '离职业务' });
  expect(state.fulfillment.shippingPlans!.find(p => p.id === 'sp-cancelled')).toMatchObject({ ownerId: 'departing', ownerName: '离职业务' });

  const record = accountHandovers(state)[0];
  expect(record.objects).toHaveLength(6);
  expect(record.objects).toEqual(expect.arrayContaining([
    expect.stringContaining('风险负责人 未关闭授信风险'),
    expect.stringContaining('面料核价快照 FC-2026-001'),
    expect.stringContaining('索样申请人 SR-2026-001'),
    expect.stringContaining('出运计划负责人 SPL-202610-001'),
  ]));

  // 交接后样品间寄出收费样：开具样品费待办必须派给接手人 successor，而非已离职员工 departing
  const fulfilled = applyMistCommand(state, {
    type: 'sample.request.fulfill',
    payload: { id: 'sr-open', sampleId: 'smp-1', quantity: 2, carrier: 'DHL', trackingNo: 'TRK-1', complete: true },
  } as MistCommand, { ...ctx, actorId: 'other', actorName: '样品员', can: (scope: string) => scope === 'products:write' || scope === 'sample:room:write' }).state as MistState;
  const feeTask = fulfilled.tasks.find(t => t.kind === 'sample-request-fee:sr-open');
  expect(feeTask).toBeDefined();
  expect(feeTask!.assigneeIds).toEqual(['successor']);
});

it('handover.customer transfers in-scope open risks, sample requests, and planned shipping plans with task reassignment while isolating unselected orders and other roles', () => {
  const f = fixture();
  const customer = f.state.customers.find(c => c.id === 'customer-1')!; // 原负责人 demo-buyer（沈禾）
  const selectedOrder = order(f.state, 'SO-G-2026-017'); // ownerId: demo-buyer
  const unselectedOrder = order(f.state, 'SO-G-2026-009'); // ownerId: demo-sales
  expect(selectedOrder.ownerId).toBe('demo-buyer');
  expect(unselectedOrder.ownerId).toBe('demo-sales');

  f.state.platform.risks.push(
    { id: 'r-cust-open', orderId: '', title: '客户授信风险', level: 'warning', basis: '超额', owner: '沈禾', ownerId: 'demo-buyer', state: 'InProgress', resolution: '', createdAt: '2026-10-10T00:00:00Z', source: { kind: 'customer', id: customer.id, label: customer.name } },
    { id: 'r-ord-open', orderId: selectedOrder.id, title: '已选订单交期风险', level: 'warning', basis: '延期', owner: '沈禾', ownerId: 'demo-buyer', state: 'Open', resolution: '', createdAt: '2026-10-10T00:00:00Z', source: { kind: 'order', id: selectedOrder.id, label: selectedOrder.code } },
    { id: 'r-ord-closed', orderId: selectedOrder.id, title: '已选订单历史风险', level: 'warning', basis: '已结', owner: '沈禾', ownerId: 'demo-buyer', state: 'Resolved', resolution: 'ok', createdAt: '2026-10-01T00:00:00Z', source: { kind: 'order', id: selectedOrder.id, label: selectedOrder.code } },
    { id: 'r-other-ord', orderId: unselectedOrder.id, title: '未选订单风险', level: 'warning', basis: '延期', owner: '顾言', ownerId: 'demo-sales', state: 'Open', resolution: '', createdAt: '2026-10-10T00:00:00Z', source: { kind: 'order', id: unselectedOrder.id, label: unselectedOrder.code } },
    { id: 'r-finance-cust', orderId: '', title: '财务牵头催收风险', level: 'warning', basis: '冻结', owner: '林舒', ownerId: 'demo-finance', state: 'InProgress', resolution: '', createdAt: '2026-10-10T00:00:00Z', source: { kind: 'customer', id: customer.id, label: customer.name } },
  );
  f.state.sampleRequests = [
    { id: 'sr-cust-open', code: 'SR-C-001', customerId: customer.id, customer: customer.name, description: '客户新季头样', quantity: 2, unit: '件', recipient: 'Alice', address: 'LDN', neededBy: '2026-10-25', note: '', fee: { amount: 50, currency: 'USD' }, state: 'open', requesterId: 'demo-buyer', requester: '沈禾', createdAt: '2026-10-10T00:00:00Z', shipments: [] },
    { id: 'sr-ord-open', code: 'SR-C-002', customerId: customer.id, customer: customer.name, orderId: selectedOrder.id, description: '已选订单产前样', quantity: 1, unit: '件', recipient: 'Alice', address: 'LDN', neededBy: '2026-10-25', note: '', fee: { amount: 40, currency: 'USD' }, state: 'sent', requesterId: 'demo-buyer', requester: '沈禾', createdAt: '2026-10-10T00:00:00Z', shipments: [] },
    { id: 'sr-unsel-ord', code: 'SR-C-003', customerId: customer.id, customer: customer.name, orderId: unselectedOrder.id, description: '未选订单船样', quantity: 1, unit: '件', recipient: 'Alice', address: 'LDN', neededBy: '2026-10-25', note: '', state: 'open', requesterId: 'demo-buyer', requester: '沈禾', createdAt: '2026-10-10T00:00:00Z', shipments: [] },
    { id: 'sr-cancelled', code: 'SR-C-004', customerId: customer.id, customer: customer.name, description: '已取消样', quantity: 1, unit: '件', recipient: 'Alice', address: 'LDN', neededBy: '2026-10-25', note: '', state: 'cancelled', requesterId: 'demo-buyer', requester: '沈禾', createdAt: '2026-10-10T00:00:00Z', shipments: [] },
  ];
  f.state.fulfillment.shippingPlans = [
    { id: 'sp-sel', code: 'SPL-C-001', customerId: customer.id, customer: customer.name, domain: 'garment', targetDate: '2026-11-15', lines: [{ orderId: selectedOrder.id, lineId: 'l1', quantity: 10 }], state: 'planned', ownerId: 'demo-buyer', ownerName: '沈禾', createdAt: '2026-10-10T00:00:00Z', updatedAt: '2026-10-10T00:00:00Z' },
    { id: 'sp-logistics', code: 'SPL-C-002', customerId: customer.id, customer: customer.name, domain: 'garment', targetDate: '2026-11-15', lines: [{ orderId: selectedOrder.id, lineId: 'l1', quantity: 10 }], state: 'planned', ownerId: 'demo-warehouse', ownerName: '陈晓', createdAt: '2026-10-10T00:00:00Z', updatedAt: '2026-10-10T00:00:00Z' },
    { id: 'sp-mixed', code: 'SPL-C-003', customerId: customer.id, customer: customer.name, domain: 'garment', targetDate: '2026-11-15', lines: [{ orderId: selectedOrder.id, lineId: 'l1', quantity: 5 }, { orderId: unselectedOrder.id, lineId: 'l2', quantity: 5 }], state: 'planned', ownerId: 'demo-buyer', ownerName: '沈禾', createdAt: '2026-10-10T00:00:00Z', updatedAt: '2026-10-10T00:00:00Z' },
    { id: 'sp-converted', code: 'SPL-C-004', customerId: customer.id, customer: customer.name, domain: 'garment', targetDate: '2026-11-01', lines: [{ orderId: selectedOrder.id, lineId: 'l1', quantity: 10 }], state: 'converted', ownerId: 'demo-buyer', ownerName: '沈禾', createdAt: '2026-10-05T00:00:00Z', updatedAt: '2026-10-05T00:00:00Z' },
  ];
  f.state.tasks.push(
    { id: 't-risk', title: '跟进客户授信风险', due: '2026-10-22', done: false, kind: 'risk', target: { view: 'risks', id: 'r-cust-open' }, assigneeIds: ['demo-buyer'] },
    { id: 't-sr-open', title: '索样 SR-C-001 寄出', due: '2026-10-25', done: false, kind: 'sample-request:sr-cust-open', target: { view: 'samples', section: 'requests', id: 'sr-cust-open' }, assigneeIds: ['demo-buyer'] },
    { id: 't-sr-fee', title: '索样 SR-C-002 开票', due: '2026-10-22', done: false, kind: 'sample-request-fee:sr-ord-open', target: { view: 'samples', section: 'requests', id: 'sr-ord-open' }, assigneeIds: ['demo-buyer'] },
    { id: 't-sr-unsel', title: '未选订单索样待办', due: '2026-10-25', done: false, kind: 'sample-request:sr-unsel-ord', target: { view: 'samples', section: 'requests', id: 'sr-unsel-ord' }, assigneeIds: ['demo-buyer'] },
    { id: 't-sp', title: '核对出运计划 SPL-C-001', due: '2026-10-22', done: false, kind: 'shipping-plan', target: { view: 'shipments', section: 'plans', id: 'sp-sel' }, assigneeIds: ['demo-buyer'] },
  );

  f.run({ customerId: customer.id, toUserId: 'demo-new', reason: '客户与选定订单交接给林舟', orderIds: [selectedOrder.id] });

  // 范围内未结对象全部移交
  expect(f.state.platform.risks.find(r => r.id === 'r-cust-open')).toMatchObject({ ownerId: 'demo-new', owner: '林舟' });
  expect(f.state.platform.risks.find(r => r.id === 'r-ord-open')).toMatchObject({ ownerId: 'demo-new', owner: '林舟' });
  expect(f.state.sampleRequests!.find(r => r.id === 'sr-cust-open')).toMatchObject({ requesterId: 'demo-new', requester: '林舟' });
  expect(f.state.sampleRequests!.find(r => r.id === 'sr-ord-open')).toMatchObject({ requesterId: 'demo-new', requester: '林舟' });
  expect(f.state.fulfillment.shippingPlans!.find(p => p.id === 'sp-sel')).toMatchObject({ ownerId: 'demo-new', ownerName: '林舟' });

  // 既有待办同步改派，未选对象待办保留
  for (const taskId of ['t-risk', 't-sr-open', 't-sr-fee', 't-sp']) {
    expect(f.state.tasks.find(t => t.id === taskId)?.assigneeIds, taskId).toEqual(['demo-new']);
  }
  expect(f.state.tasks.find(t => t.id === 't-sr-unsel')?.assigneeIds).toEqual(['demo-buyer']);

  // 已关闭/已取消/已转换历史、未选订单对象与其他岗位牵头对象均保持不变
  expect(f.state.platform.risks.find(r => r.id === 'r-ord-closed')).toMatchObject({ ownerId: 'demo-buyer', owner: '沈禾' });
  expect(f.state.platform.risks.find(r => r.id === 'r-other-ord')).toMatchObject({ ownerId: 'demo-sales', owner: '顾言' });
  expect(f.state.platform.risks.find(r => r.id === 'r-finance-cust')).toMatchObject({ ownerId: 'demo-finance', owner: '林舒' });
  expect(f.state.sampleRequests!.find(r => r.id === 'sr-unsel-ord')).toMatchObject({ requesterId: 'demo-buyer', requester: '沈禾' });
  expect(f.state.sampleRequests!.find(r => r.id === 'sr-cancelled')).toMatchObject({ requesterId: 'demo-buyer', requester: '沈禾' });
  expect(f.state.fulfillment.shippingPlans!.find(p => p.id === 'sp-logistics')).toMatchObject({ ownerId: 'demo-warehouse', ownerName: '陈晓' });
  expect(f.state.fulfillment.shippingPlans!.find(p => p.id === 'sp-mixed')).toMatchObject({ ownerId: 'demo-buyer', ownerName: '沈禾' });
  expect(f.state.fulfillment.shippingPlans!.find(p => p.id === 'sp-converted')).toMatchObject({ ownerId: 'demo-buyer', ownerName: '沈禾' });
});

it('handover.customer does not detach a dev-fee invoice risk from its owned development while still transferring standalone customer invoice risks', () => {
  const f = fixture();
  const customer = f.state.customers.find(c => c.id === 'customer-1')!; // ownerId: demo-buyer
  f.state.devs.push({ id: 'dev-owned', code: 'DEV-OWNED', name: '羊毛大衣开发', customerId: customer.id, owner: '沈禾', ownerId: 'demo-buyer' } as any);
  f.state.invoices.push(
    { id: 'inv-dev-owned', code: 'DEV-INV-99', orderId: '', order: 'DEV-OWNED', customer: customer.name, customerId: customer.id, devId: 'dev-owned', due: '2026-09-01', amount: 300, open: 300, currency: 'USD', financeStatus: 'confirmed' } as any,
    { id: 'inv-opening-cust', code: 'OPEN-INV-99', orderId: '', order: '期初', customer: customer.name, customerId: customer.id, due: '2026-09-01', amount: 500, open: 500, currency: 'USD', financeStatus: 'confirmed', opening: { originalAmount: 500, note: '期初', registeredAt: '2026-10-01T00:00:00Z', registeredBy: '财务' } } as any,
  );
  f.state.platform.risks.push(
    { id: 'r-dev-inv', orderId: '', title: '开发费发票逾期风险', level: 'warning', basis: '逾期', owner: '沈禾', ownerId: 'demo-buyer', state: 'InProgress', resolution: '', createdAt: '2026-10-10T00:00:00Z', source: { kind: 'invoice', id: 'inv-dev-owned', label: 'DEV-INV-99' } },
    { id: 'r-open-inv', orderId: '', title: '期初发票逾期风险', level: 'warning', basis: '逾期', owner: '沈禾', ownerId: 'demo-buyer', state: 'InProgress', resolution: '', createdAt: '2026-10-10T00:00:00Z', source: { kind: 'invoice', id: 'inv-opening-cust', label: 'OPEN-INV-99' } },
  );

  f.run({ customerId: customer.id, toUserId: 'demo-new', reason: '仅移交客户，不移交开发案' });

  // 开发案未随客户移交，其开发费发票风险留在原开发负责人名下，避免接手人 403 死锁
  expect(f.state.devs.find(d => d.id === 'dev-owned')?.ownerId).toBe('demo-buyer');
  expect(f.state.platform.risks.find(r => r.id === 'r-dev-inv')).toMatchObject({ ownerId: 'demo-buyer', owner: '沈禾' });
  // 无开发案/无订单的独立客户期初发票风险正常移交给新客户负责人
  expect(f.state.platform.risks.find(r => r.id === 'r-open-inv')).toMatchObject({ ownerId: 'demo-new', owner: '林舟' });
});
