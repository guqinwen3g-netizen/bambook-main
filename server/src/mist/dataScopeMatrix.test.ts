import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { createMistState, applyMistCommand, mistCommandPermission } from '../shared/mistWorkspace';
import { getDefaultScopeListForRole, SYSTEM_ROLE_IDS, type SystemRoleId } from '../_shared/rolePermissionMatrix';
import { MistRepository, type MistContract } from './repository';
import { MistPrivateFiles } from './files';
import { agentGet, agentQuery, agentRelated } from './agentRead';
import { handleMcpMessage } from './agentMcp';
import { runMistAssistant } from './assistant';
import { MemoryMistDatabase, testAuthority } from './__tests__/support';
import { teamWeeklyReport } from '../shared/mistTeam';

// 规格 §2 / P3：岗位 × 越权读写矩阵。示例数据：customer-0、customer-2 跟进人 demo-sales，customer-1 跟进人 demo-buyer。
const COMPANY = '11111111-1111-4111-8111-111111111111';
// 面料订单的 id 由种子生成，按单号取，不依赖生成顺序。
let F1 = '', F2 = '', F3 = '', ALL_ORDERS: string[] = [];
const GARMENT_ORDERS = ['SO-G-2026-018', 'SO-G-2026-017', 'SO-G-2026-015', 'SO-G-2026-012', 'SO-G-2026-009'];
const contract: MistContract = { createMistState, applyMistCommand, mistCommandPermission };
const PEOPLE: Record<string, { role: SystemRoleId | 'owner' }> = {
  boss: { role: 'owner' }, finance: { role: SYSTEM_ROLE_IDS.FINANCE }, qc: { role: SYSTEM_ROLE_IDS.QC }, logistics: { role: SYSTEM_ROLE_IDS.LOGISTICS },
  head: { role: SYSTEM_ROLE_IDS.SALES_MANAGER }, 'demo-sales': { role: SYSTEM_ROLE_IDS.SALES }, 'demo-buyer': { role: SYSTEM_ROLE_IDS.SALES }, teammate: { role: SYSTEM_ROLE_IDS.SALES }, loner: { role: SYSTEM_ROLE_IDS.SALES },
};
let root: string, db: MemoryMistDatabase, repo: MistRepository, workspaceId: string, auth: ReturnType<typeof testAuthority>;
const actor = (userId: string): any => { const role = PEOPLE[userId].role; return role === 'owner' ? { userId, displayName: userId, roles: ['owner'], departmentIds: [], companyId: COMPANY } : { userId, displayName: userId, roles: [], roleIds: [`${role}@${COMPANY}`], departmentIds: [], companyId: COMPANY, authorizationLoaded: true }; };
const orders = async (userId: string) => (await repo.get(actor(userId), workspaceId)).state.orders.map(o => o.id).sort();

describe('development invoices follow the exact development scope', () => {
  const seedBilling = () => {
    const state = db.workspaces.get(workspaceId)!.state;
    const original = structuredClone(state.devs[0]);
    const version = structuredClone(state.versions.find((v: any) => v.devId === original.id));
    const dev = { ...original, id: 'billing-dev', ownerId: 'loner', owner: 'loner', customerId: 'customer-1', customer: state.customers.find((c: any) => c.id === 'customer-1').name,
      values: { ...original.values, initiator: 'customer', charged: true }, versionIds: ['billing-version'], currentVersionId: 'billing-version', billing: { makingFees: [] }, closure: { kind: 'archived', reason: '业务已结束', at: '2026-10-13T00:00:00Z', by: 'loner' } };
    state.devs.push(dev);
    state.versions.push({ ...version, id: 'billing-version', devId: dev.id });
    state.files.push({ id: 'billing-original', name: 'invoice.pdf', mimeType: 'application/pdf', size: 5, storageKey: 'fixture', createdAt: '2026-10-13T00:00:00Z', uploadedBy: 'loner' });
    return dev;
  };
  it('lets the scoped business owner issue, read and correct an archived development invoice', async () => {
    const dev = seedBilling();
    const run = async (user: string, command: any) => repo.execute(actor(user), workspaceId, { requestId: randomUUID(), expectedRevision: db.workspaces.get(workspaceId)!.revision, command });
    const charge = await run('loner', { type: 'development.charge.add', payload: { devId: dev.id, versionIds: ['billing-version'], description: '开发服务', amount: 180, currency: 'USD', evidence: '客户书面约定' } });
    const issued = await run('loner', { type: 'development.billing.issue', payload: { devId: dev.id, chargeIds: [charge.receipt.result.id], number: 'DI-SCOPE-1', due: '2026-10-20', fileIds: ['billing-original'] } });
    const id = issued.receipt.result.id;
    expect(issued.workspace.state.invoices.find(i => i.id === id)).toMatchObject({ devId: dev.id, financeStatus: 'pending', amount: 180, open: 0 });
    expect((await repo.get(actor('loner'), workspaceId)).state.invoices.some(i => i.id === id)).toBe(true);
    await run('finance', { type: 'finance.receivable.reject', payload: { invoiceId: id, reason: '更正原件' } });
    const corrected = await run('loner', { type: 'development.billing.issue', payload: { devId: dev.id, chargeIds: [charge.receipt.result.id], number: 'DI-SCOPE-2', due: '2026-10-20', fileIds: ['billing-original'] } });
    expect(corrected.workspace.state.invoices.find(i => i.id === id)).toMatchObject({ financeStatus: 'rejected', open: 0 });
    expect(corrected.workspace.state.invoices.find(i => i.id === corrected.receipt.result.id)).toMatchObject({ financeStatus: 'pending', amount: 180 });
  });
  it('keeps another development invoice hidden even for the same customer and denies issuance on it atomically', async () => {
    const dev = seedBilling(), state = db.workspaces.get(workspaceId)!.state;
    state.devs.push({ ...structuredClone(dev), id: 'hidden-billing-dev', ownerId: 'demo-buyer', versionIds: [], currentVersionId: null });
    state.invoices.push({ id: 'hidden-dev-invoice', code: 'DI-PRIVATE', devId: 'hidden-billing-dev', customerId: dev.customerId, customer: dev.customer, orderId: '', order: '', amount: 91, open: 91, currency: 'USD', due: '2026-10-20', financeStatus: 'confirmed' });
    expect((await repo.get(actor('loner'), workspaceId)).state.invoices.some(i => i.id === 'hidden-dev-invoice')).toBe(false);
    const before = structuredClone(db.workspaces.get(workspaceId)!.state), count = db.receipts.size;
    await expect(repo.execute(actor('loner'), workspaceId, { requestId: randomUUID(), expectedRevision: 0, command: { type: 'development.billing.issue', payload: { devId: 'hidden-billing-dev', chargeIds: [], number: 'NO', due: '2026-10-20', fileIds: [] } } })).rejects.toMatchObject({ status: 404 });
    expect(db.workspaces.get(workspaceId)!.state).toEqual(before);
    expect(db.receipts.size).toBe(count);
  });
});
it('lets the customer owner collect their standalone opening balance without extending finance authority or ordinary invoice scope', async () => {
  const stored = db.workspaces.get(workspaceId)!;
  const run = (user: string, command: any) => repo.execute(actor(user), workspaceId, {
    requestId: randomUUID(), expectedRevision: stored.revision, command,
  });
  const state = stored.state;
  const rows = ['customer-0', 'customer-1', 'customer-2'].map((customerId, i) => ({
    customer:state.customers.find((c:any)=>c.id===customerId).code,reference:'OPEN-'+i,issuedAt:'2026-08-01',due:'2026-09-01',currency:'USD',amount:'25',
  }));
  await run('finance', {type:'opening.receivable.import',payload:{rows}});
  const imported = db.workspaces.get(workspaceId)!.state.invoices;
  const mine = imported.find((i:any)=>i.code==='OPEN-0'), other=imported.find((i:any)=>i.code==='OPEN-1');
  const visible = (await repo.get(actor('demo-sales'),workspaceId)).state.invoices;
  expect(visible.find(i=>i.id===mine.id)).toMatchObject({customerId:'customer-0',orderId:'',open:25});
  expect(visible.some(i=>i.id===other.id)).toBe(false);
  expect((await repo.get(actor('loner'),workspaceId)).state.invoices.some(i=>i.id===mine.id)).toBe(false);
  const sharedOnly=(await repo.get(actor('teammate'),workspaceId)).state;
  expect(sharedOnly.orders.some(o=>o.customerId==='customer-2')).toBe(true);
  expect(sharedOnly.invoices.some(i=>i.code==='OPEN-2')).toBe(false);
  const before = db.workspaces.get(workspaceId)!.revision;
  const ownInvoiceOwner=actor('demo-sales');
  await expect(repo.execute(ownInvoiceOwner,workspaceId,{requestId:randomUUID(),expectedRevision:db.workspaces.get(workspaceId)!.revision,command:{type:'opening.receivable.void',payload:{invoiceId:mine.id,reason:'财务作废'}}})).rejects.toMatchObject({status:403});
  expect(db.workspaces.get(workspaceId)!.revision).toBe(before);
  const follow=await repo.execute(ownInvoiceOwner,workspaceId,{requestId:randomUUID(),expectedRevision:db.workspaces.get(workspaceId)!.revision,command:{type:'crm.followUp.save',payload:{customerId:'customer-0',method:'call',at:'2026-10-13T00:00:00Z',content:'核对期初未收',link:{kind:'invoice',id:mine.id},collection:{level:2}}}});
  expect(follow.workspace.state.crm.followUps.find(f=>f.id===follow.receipt.result.id)?.link).toEqual({kind:'invoice',id:mine.id});
});
it('keeps sample fee issuance in the business scope and posting in finance', async () => {
  const state = db.workspaces.get(workspaceId)!.state;
  const request = { id: 'paid-sample', code: 'SR-1', state: 'sent', requesterId: 'demo-sales', customerId: 'customer-0', customer: 'Customer', fee: { amount: 12, currency: 'USD' }, shipments: [] };
  state.sampleRequests = [request, { ...structuredClone(request), id: 'outside', customerId: 'customer-1', requesterId: 'demo-buyer' }];
  state.files.push({ id: 'sample-original', name: 'sample.txt', mimeType: 'text/plain', size: 5, storageKey: 'fixture', createdAt: '2026-10-13T00:00:00Z', uploadedBy: 'demo-sales' });
  const run = (user: string, command: any) => repo.execute(actor(user), workspaceId, { requestId: randomUUID(), expectedRevision: db.workspaces.get(workspaceId)!.revision, command });
  const issue = (id: string) => ({ type: 'sample.request.invoice', payload: { id, number: 'SF-1', due: '2026-11-04', fileIds: ['sample-original'] } });
  const before = db.workspaces.get(workspaceId)!.revision;
  await expect(run('demo-sales', issue('outside'))).rejects.toMatchObject({ status: 404 });
  await expect(run('finance', issue(request.id))).rejects.toMatchObject({ status: 403 });
  expect(db.workspaces.get(workspaceId)!.revision).toBe(before);
  const issued = await run('demo-sales', issue(request.id));
  const invoiceId = issued.receipt.result.invoiceId;
  expect(issued.workspace.state.invoices.find(i => i.id === invoiceId)).toMatchObject({ sampleRequestId: request.id, amount: 12, issuedById: 'demo-sales', open: 0, financeStatus: 'pending' });
  const confirm = { type: 'finance.receivable.confirm', payload: { invoiceId } };
  await expect(run('demo-sales', confirm)).rejects.toMatchObject({ status: 403 });
  expect(db.workspaces.get(workspaceId)!.revision).toBe(before + 1);
  const posted = await run('finance', confirm);
  expect(posted.workspace.state.invoices.find(i => i.id === invoiceId)).toMatchObject({ open: 12, financeStatus: 'confirmed' });
  const collection = {
    type: 'crm.followUp.save',
    payload: {customerId:'customer-0',method:'call',at:'2026-10-13T00:00:00Z',content:'核对样品费',link:{kind:'invoice',id:invoiceId},collection:{level:1}},
  };
  const logged = await run('demo-sales', collection);
  const followId = logged.receipt.result.id;
  expect(logged.workspace.state.crm.followUps.find(f=>f.id===followId)?.link).toEqual(collection.payload.link);
  expect((await repo.get(actor('demo-buyer'),workspaceId)).state.crm.followUps.some(f=>f.id===followId)).toBe(false);
});
beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), 'mist-scope-matrix-'));
  db = new MemoryMistDatabase(); auth = testAuthority();
  for (const [userId, { role }] of Object.entries(PEOPLE)) { auth.users.set(userId, { active: true, permissions: role === 'owner' ? getDefaultScopeListForRole(SYSTEM_ROLE_IDS.SUPER_ADMIN) : getDefaultScopeListForRole(role) }); db.companyMembers.push({ companyId: COMPANY, userId, status: 'active' }); }
  // 部门：业务部（负责人 head）→ 二组（demo-buyer 所在）。
  db.departments.push({ id: 'sales-dept', companyId: COMPANY, parentId: null, headId: 'head' }, { id: 'sales-2', companyId: COMPANY, parentId: 'sales-dept', headId: null });
  db.userDepartments.set('demo-buyer', 'sales-2');
  // 小组：teammate 在「Maison Lune 组」，范围为 customer-2 全部。
  db.teams.push({ id: 'team-lune', name: 'Maison Lune 组', companyId: COMPANY }); db.teamMembers.push({ teamId: 'team-lune', userId: 'teammate' });
  let n = 0; const state: any = createMistState({ id: () => `id-${++n}`, now: '2026-10-13T00:00:00Z', actorName: 'boss' } as any, 'demo');
  state.teamScopes = [{ teamId: 'team-lune', teamName: 'Maison Lune 组', conditions: [{ id: 'c1', customerId: 'customer-2' }], picks: [], exclusions: [], updatedAt: '', updatedById: 'boss', updatedBy: 'boss', history: [] }];
  const byCode = (code: string) => state.orders.find((o: any) => o.code === code)!.id as string;
  F1 = byCode('SO-F-26-001'); F2 = byCode('SO-F-26-002'); F3 = byCode('SO-F-26-003'); ALL_ORDERS = [F3, F2, F1, ...GARMENT_ORDERS];
  workspaceId = randomUUID();
  db.workspaces.set(workspaceId, { id: workspaceId, ownerId: 'boss', companyId: COMPANY, slug: `company@${COMPANY}`, name: '公司', revision: 0, state, createdAt: new Date(), updatedAt: new Date() });
  repo = new MistRepository(db, contract, new MistPrivateFiles(root), auth.authorize, () => new Date('2026-10-13T04:00:00Z'));
});
afterEach(async () => { await rm(root, { recursive: true, force: true }); });

describe('manual samples retain trusted registering/handling account scope',()=>{
 const input=()=>({name:'棉斜纹米样',category:'面料',form:'米样',unit:'米',quantity:3,location:'A01',size:'150cm',color:'军绿',source:{kind:'manual' as const,description:'目录留样，不关联商业订单'},fileIds:[],note:''});
 const executeManual=(who:string,command:any)=>repo.execute(actor(who),workspaceId,{requestId:randomUUID(),expectedRevision:db.workspaces.get(workspaceId)!.revision,command});
 it('allows a restricted registrar, exact borrower and department supervisor without sharing a sibling or other business sources',async()=>{
  db.userDepartments.set('demo-sales','sales-dept');
  const original=structuredClone(db.workspaces.get(workspaceId).state),created=await executeManual('demo-sales',{type:'fulfillment.samples.create',payload:input()}),id=created.receipt.result.id!;
  const sample=created.workspace.state.fulfillment.samples.find(s=>s.id===id)!;expect(sample).toMatchObject({registeredById:'demo-sales',source:{kind:'manual'},quantity:3,available:3});
  await executeManual('demo-sales',{type:'fulfillment.samples.create',payload:{...input(),name:'另一份留样'}});
  expect((await repo.get(actor('demo-buyer'),workspaceId)).state.fulfillment.samples.some(s=>s.id===id)).toBe(false);
  const loan=await executeManual('demo-sales',{type:'fulfillment.samples.move',payload:{id,kind:'lend',quantity:2,borrowerId:'demo-buyer',person:'',location:'',note:'核对组织'}});
  const beforeOrders=await orders('demo-buyer'),buyer=await repo.get(actor('demo-buyer'),workspaceId);
  expect(buyer.state.fulfillment.samples.filter(s=>s.source.kind==='manual').map(s=>s.id)).toEqual([id]);
  for(let i=0;i<2;i++)await executeManual('demo-buyer',{type:'fulfillment.samples.move',payload:{id,kind:'return',loanId:loan.receipt.result.id!,quantity:1,person:'demo-buyer',location:'B02',note:'分次归还'}});
  const returned=await repo.get(actor('demo-buyer'),workspaceId);expect(returned.state.fulfillment.samples.find(s=>s.id===id)).toMatchObject({registeredById:'demo-sales',quantity:3,available:3});
  expect(returned.state.fulfillment.sampleMovements.filter(m=>m.sampleId===id&&m.kind==='return')).toHaveLength(2);expect(await orders('demo-buyer')).toEqual(beforeOrders);
  expect((await repo.get(actor('head'),workspaceId)).state.fulfillment.samples.some(s=>s.id===id)).toBe(true);
  expect((await repo.get({...actor('loner'),displayName:'demo-sales'},workspaceId)).state.fulfillment.samples.some(s=>s.id===id)).toBe(false);
  expect(db.workspaces.get(workspaceId).state.fulfillment.stock).toEqual(original.fulfillment.stock);
  expect(db.workspaces.get(workspaceId).state.fulfillment.samples.filter((s:any)=>original.fulfillment.samples.some((x:any)=>x.id===s.id))).toEqual(original.fulfillment.samples);
  for(const old of original.fulfillment.sampleMovements)expect(db.workspaces.get(workspaceId).state.fulfillment.sampleMovements.find((m:any)=>m.id===old.id)).toEqual(old);
 });
 it('rejects forged registrar IDs on create/edit without persisting a sample, changed owner or receipt',async()=>{
  const before=structuredClone(db.workspaces.get(workspaceId)),receipts=db.receipts.size;
  await expect(executeManual('demo-sales',{type:'fulfillment.samples.create',payload:{...input(),registeredById:'loner'}})).rejects.toMatchObject({status:422,message:expect.stringContaining('登记人')});
  expect(db.workspaces.get(workspaceId)).toEqual(before);expect(db.receipts.size).toBe(receipts);
  const created=await executeManual('demo-sales',{type:'fulfillment.samples.create',payload:input()}),id=created.receipt.result.id!,saved=structuredClone(db.workspaces.get(workspaceId)),count=db.receipts.size;
  await expect(executeManual('demo-sales',{type:'fulfillment.samples.edit',payload:{id,location:'A01',fileIds:[],note:'',registeredById:'loner'}})).rejects.toMatchObject({status:422,message:expect.stringContaining('登记人')});
  expect(db.workspaces.get(workspaceId)).toEqual(saved);expect(db.receipts.size).toBe(count);
 });
 it('does not bypass company binding or products write permission with a manual sample ID',async()=>{
  const created=await executeManual('demo-sales',{type:'fulfillment.samples.create',payload:input()}),id=created.receipt.result.id!,before=structuredClone(db.workspaces.get(workspaceId)),receipts=db.receipts.size;
  await expect(repo.get({...actor('demo-sales'),companyId:'22222222-2222-4222-8222-222222222222'},workspaceId)).rejects.toMatchObject({status:404});
  await expect(executeManual('qc',{type:'fulfillment.samples.move',payload:{id,kind:'move',quantity:0,person:'',location:'B02',note:'不得越权'}})).rejects.toMatchObject({status:403});
  expect(db.workspaces.get(workspaceId)).toEqual(before);expect(db.receipts.size).toBe(receipts);
 });
});

describe('row-level data scope by role', () => {
  it.each(['email.link', 'email.bulk', 'email.draft.save'])('%s rejects a business reference outside the current group', async type => {
    const raw = db.workspaces.get(workspaceId)!.state, message = raw.email.messages[0], account = raw.email.accounts.find((a: any) => a.id === message.accountId);
    const link = { kind: 'order', id: 'SO-G-2026-017' };
    const payload = type === 'email.bulk' ? { ids: [message.id], action: 'link', link }
      : type === 'email.draft.save' ? { input: { accountId: account.id, from: account.address, to: 'buyer@example.com', cc: '', bcc: '', subject: '交期', body: '', template: '', fileIds: [], links: [link] } }
      : { id: message.id, link };
    const before = structuredClone(raw);
    await expect(repo.execute(actor('demo-sales'), workspaceId, { requestId: randomUUID(), expectedRevision: 0, command: { type, payload } as any })).rejects.toMatchObject({ code: 'NOT_FOUND', status: 404 });
    expect(db.workspaces.get(workspaceId)!.state).toEqual(before);
    expect(db.receipts.size).toBe(0);
  });
  it.each(['email.link', 'email.bulk', 'email.draft.save'])('%s requires target module read permission, not merely mailbox write permission', async type => {
    auth.users.get('demo-sales')!.permissions = ['emails:read', 'emails:write'];
    const raw = db.workspaces.get(workspaceId)!.state, message = raw.email.messages[0], account = raw.email.accounts.find((a: any) => a.id === message.accountId);
    const link = { kind: 'order', id: 'SO-G-2026-018' };
    const payload = type === 'email.bulk' ? { ids: [message.id], action: 'link', link }
      : type === 'email.draft.save' ? { input: { accountId: account.id, from: account.address, to: 'buyer@example.com', cc: '', bcc: '', subject: '交期', body: '', template: '', fileIds: [], links: [link] } }
      : { id: message.id, link };
    const before = structuredClone(raw);
    await expect(repo.execute(actor('demo-sales'), workspaceId, { requestId: randomUUID(), expectedRevision: 0, command: { type, payload } as any })).rejects.toMatchObject({ code: 'NOT_FOUND', status: 404 });
    expect(db.workspaces.get(workspaceId)!.state).toEqual(before);
    expect(db.receipts.size).toBe(0);
  });
  it.each(['disabled', 'deleted', 'left'])('rejects a %s follow-up assignee despite a stale mailbox authorization', async condition => {
    if (condition === 'left') db.companyMembers.find(member => member.userId === 'demo-buyer')!.status = 'left';
    else db.accounts.set('demo-buyer', condition === 'deleted' ? { deletedAt: new Date() } : { status: 'disabled' });
    const raw = db.workspaces.get(workspaceId)!.state, before = structuredClone(raw);
    raw.email.accounts[0].memberIds = ['demo-buyer'];
    before.email.accounts[0].memberIds = ['demo-buyer'];
    await expect(repo.execute(actor('demo-sales'), workspaceId, { requestId: randomUUID(), expectedRevision: 0, command: { type: 'email.followUp', payload: { id: raw.email.messages[0].id, ownerId: 'demo-buyer', due: '2026-11-02', note: '' } } })).rejects.toMatchObject({ code: 'PRECONDITION', status: 422 });
    expect(db.workspaces.get(workspaceId)!.state).toEqual(before);
    expect(db.receipts.size).toBe(0);
  });
  it('allows linking a currently readable order in the salesperson own scope', async () => {
    const raw = db.workspaces.get(workspaceId)!.state, id = raw.email.messages[1].id, link = { kind: 'order', id: 'SO-G-2026-018' };
    const result = await repo.execute(actor('demo-sales'), workspaceId, { requestId: randomUUID(), expectedRevision: 0, command: { type: 'email.link', payload: { id, link } } });
    expect(result.workspace.state.email.messages.find(message => message.id === id)!.links).toContainEqual(link);
  });
  it('rejects a foreign-company business ID rather than creating a dangling email link', async () => {
    const raw = db.workspaces.get(workspaceId)!.state, before = structuredClone(raw);
    await expect(repo.execute(actor('demo-sales'), workspaceId, { requestId: randomUUID(), expectedRevision: 0, command: { type: 'email.link', payload: { id: raw.email.messages[0].id, link: { kind: 'order', id: 'foreign-company-order' } } } })).rejects.toMatchObject({ code: 'NOT_FOUND' });
    expect(db.workspaces.get(workspaceId)!.state).toEqual(before);
  });
  it.each(['boss', 'finance', 'qc', 'logistics'])('%s sees every order company-wide', async userId => {
    expect(await orders(userId)).toEqual([...ALL_ORDERS].sort());
  });
  it('a salesperson sees own orders and orders of customers they follow, with their downstream only', async () => {
    expect(await orders('demo-sales')).toEqual(['SO-G-2026-009', 'SO-G-2026-012', 'SO-G-2026-015', 'SO-G-2026-018', F1]);
    const state = (await repo.get(actor('demo-sales'), workspaceId)).state;
    expect(state.orderLines.every(line => ['SO-G-2026-009', 'SO-G-2026-012', 'SO-G-2026-015', 'SO-G-2026-018', F1].includes(line.orderId))).toBe(true);
    expect(state.fulfillment.purchases.every(p => p.orderId !== 'SO-G-2026-017')).toBe(true);
    expect(state.tasks.some(task => task.target?.view === 'orders/detail' && task.target.id === 'SO-G-2026-017' && !task.assigneeIds?.includes('demo-sales'))).toBe(false); // 指派给本人的待办保留
    expect(state.customers).toHaveLength(6); // 档案全公司共享
  });
  it.each(['demo-sales', 'demo-buyer', 'loner'])('%s can read company marketing and seasonal materials while orders stay scoped', async userId => {
    const raw = db.workspaces.get(workspaceId)!.state;
    const view = (await repo.get(actor(userId), workspaceId)).state;
    expect(view.market.leads).toEqual(raw.market.leads);
    expect(view.market.campaigns).toEqual(raw.market.campaigns);
    expect(view.market.lookbooks).toEqual(raw.market.lookbooks);
    expect(view.market.seasons).toEqual(raw.market.seasons);
    expect(view.market.trends).toEqual(raw.market.trends);
    expect(view.market.shows).toEqual(raw.market.shows);
    expect(view.orders.length).toBeLessThan(raw.orders.length);
  });
  it('a salesperson without customers, orders or groups sees no business records', async () => {
    const state = (await repo.get(actor('loner'), workspaceId)).state;
    expect(state.orders).toEqual([]); expect(state.devs).toEqual([]); expect(state.market.quotations).toEqual([]); expect(state.crm.opportunities).toEqual([]);
    expect(state.invoices).toEqual([]); expect(state.fulfillment.shipments).toEqual([]);
  });
  it('scopes customer activity to its actual opportunity through normal CRM commands', async () => {
    const created = await repo.execute(actor('demo-sales'), workspaceId, { requestId: 'scoped-crm-create', expectedRevision: 0,
      command: { type: 'crm.opportunity.save', payload: { input: { customerId: 'customer-2', title: 'Private fabric demand', domain: 'fabric', amount: '19000', currency: 'USD', expectedDate: '2026-11-10', ownerId: 'demo-sales', note: '', devIds: [], quotationIds: [], orderIds: [] } } } });
    const id = String(created.receipt.result.id);
    db.workspaces.get(workspaceId)!.state.events.unshift({ id: 'wrong-customer-source', entityType: 'customer', entityId: 'customer-1', actor: 'sales', at: '2026-10-13T00:00:00Z', text: 'Wrong customer anchor', fileIds: [], businessRef: { kind: 'opportunity', id } });
    const outside = (await repo.get(actor('loner'), workspaceId)).state;
    expect(outside.customers.some(row => row.id === 'customer-2')).toBe(true);
    expect(outside.crm.opportunities.some(row => row.id === id)).toBe(false);
    expect(outside.events.some(row => row.text.includes('Private fabric demand'))).toBe(false);
    const peer = (await repo.get(actor('teammate'), workspaceId)).state;
    expect(peer.crm.opportunities.some(row => row.id === id)).toBe(true);
    expect(peer.events.some(row => row.text.includes('Private fabric demand'))).toBe(true);
    expect(peer.events.some(row => row.id === 'wrong-customer-source')).toBe(false);
    const updated = await repo.execute(actor('demo-sales'), workspaceId, { requestId: 'scoped-crm-stage', expectedRevision: created.workspace.revision,
      command: { type: 'crm.opportunity.stage', payload: { id, stage: 'sampling', note: 'Customer requested samples' } } });
    expect(updated.workspace.state.events[0].businessRef).toEqual({ kind: 'opportunity', id });
    const follow = await repo.execute(actor('demo-sales'), workspaceId, { requestId: 'scoped-crm-followup', expectedRevision: updated.workspace.revision,
      command: { type: 'crm.followUp.save', payload: { customerId: 'customer-2', method: 'call', content: 'Private fabric terms', at: '2026-10-13T03:00:00Z', nextDate: '', link: { kind: 'opportunity', id } } } });
    const followId = String(follow.receipt.result.id);
    expect(follow.workspace.state.events[0].businessRef).toEqual({ kind: 'followUp', id: followId });
    expect((await repo.get(actor('loner'), workspaceId)).state.events.some(row => row.businessRef?.id === followId)).toBe(false);
    expect((await repo.get(actor('teammate'), workspaceId)).state.events.some(row => row.businessRef?.id === followId)).toBe(true);
    db.teamMembers[0].leftAt = new Date();
    expect((await repo.get(actor('teammate'), workspaceId)).state.events.some(row => row.text.includes('Private fabric demand'))).toBe(false);
  });
  it('does not expose old ambiguous customer-business activity or a mismatched source reference', async () => {
    const source = db.workspaces.get(workspaceId)!.state;
    source.events.unshift({ id: 'old-private', entityType: 'customer', entityId: 'customer-2', actor: 'sales', at: '2026-10-13T00:00:00Z', text: 'Legacy customer business detail', fileIds: [] });
    source.events.unshift({ id: 'bad-ref', entityType: 'customer', entityId: 'customer-1', actor: 'sales', at: '2026-10-13T00:00:00Z', text: 'Mismatched customer detail', fileIds: [], businessRef: { kind: 'opportunity', id: 'missing' } } as any);
    expect((await repo.get(actor('loner'), workspaceId)).state.events.some(row => ['old-private', 'bad-ref'].includes(row.id))).toBe(false);
    expect((await repo.get(actor('demo-sales'), workspaceId)).state.events.some(row => row.id === 'old-private')).toBe(true);
    expect((await repo.get(actor('boss'), workspaceId)).state.events.some(row => row.id === 'old-private')).toBe(true);
  });
  it('keeps row filtering when hiding team-management history from ordinary staff', async () => {
    const source = db.workspaces.get(workspaceId)!.state;
    source.events.unshift({ id: 'hidden-order-event', entityType: 'order', entityId: 'SO-G-2026-017', actor: 'buyer', at: '2026-10-13T00:00:00Z', text: 'Other business private detail', fileIds: [] });
    source.events.unshift({ id: 'scope-management-event', entityType: 'teamScope', entityId: 'team-lune', actor: 'boss', at: '2026-10-13T00:00:00Z', text: 'Private scope configuration', fileIds: [] });
    const view = (await repo.get(actor('demo-sales'), workspaceId)).state;
    expect(view.events.some(row => ['hidden-order-event', 'scope-management-event'].includes(row.id))).toBe(false);
    expect(source.events.some(row => row.id === 'hidden-order-event')).toBe(true);
  });
  it('a department head sees members of the department and its sub-departments', async () => {
    expect(await orders('head')).toEqual(expect.arrayContaining(['SO-G-2026-017', F3, F2]));
    expect(await orders('head')).not.toContain('SO-G-2026-018');
  });
  it('a group member sees the group scope and nothing else', async () => {
    expect(await orders('teammate')).toEqual(['SO-G-2026-012']);
    db.teamMembers[0].leftAt = new Date();
    expect(await orders('teammate')).toEqual([]);
  });
  it.each(['leave', 'narrow', 'dissolve'])('revokes already-open group records immediately after %s, including writes at the current revision', async change => {
    const subject = actor('teammate');
    const opened = await repo.get(subject, workspaceId);
    const orderId = 'SO-G-2026-012';
    expect(opened.state.orders.map(row => row.id)).toContain(orderId);
    if (change === 'leave') db.teamMembers[0].leftAt = new Date();
    else if (change === 'dissolve') db.teams[0].deletedAt = 1n;
    else {
      auth.users.get('boss')!.permissions.push('hr:write');
      await repo.execute(actor('boss'), workspaceId, { requestId: 'narrow-scope', expectedRevision: opened.revision,
        command: { type: 'teamScope.save', payload: { teamId: 'team-lune', conditions: [], picks: [], exclusions: [] } } });
    }
    expect((await repo.get(subject, workspaceId)).state.orders.map(row => row.id)).not.toContain(orderId);
    const before = structuredClone(db.workspaces.get(workspaceId)), receipts = db.receipts.size;
    await expect(repo.execute(subject, workspaceId, { requestId: 'stale-open-order', expectedRevision: before.revision,
      command: { type: 'order.checklist', payload: { orderId, itemId: `${orderId}-check-0`, done: true } } } as any)).rejects.toMatchObject({ status: 404 });
    expect(db.workspaces.get(workspaceId)).toEqual(before);
    expect(db.receipts.size).toBe(receipts);
  });
  it('clears old managed-line access immediately through member.groups.set, without removing department access', async () => {
    const setGroups = (groups: ('fabric' | 'garment')[], requestId: string) => repo.execute(actor('boss'), workspaceId, {
      requestId, expectedRevision: db.workspaces.get(workspaceId)!.revision,
      command: { type: 'member.groups.set', payload: { userId: 'head', groups } },
    });
    await setGroups(['fabric'], 'manage-fabric');
    expect(await orders('head')).toContain(F1);
    await setGroups([], 'stop-managing-fabric');
    expect(await orders('head')).not.toContain(F1);
    expect(await orders('head')).toContain('SO-G-2026-017');
    const before = structuredClone(db.workspaces.get(workspaceId)), receipts = db.receipts.size;
    await expect(repo.execute(actor('head'), workspaceId, { requestId: 'old-line-write', expectedRevision: before.revision,
      command: { type: 'order.checklist', payload: { orderId: F1, itemId: `${F1}-check-0`, done: true } } } as any)).rejects.toMatchObject({ status: 404 });
    expect(db.workspaces.get(workspaceId)).toEqual(before);
    expect(db.receipts.size).toBe(receipts);
  });
  it('does not retain write authority from an already-open session after the job loses its permission', async () => {
    const subject = actor('demo-sales'), opened = await repo.get(subject, workspaceId);
    auth.users.get('demo-sales')!.permissions = ['orders:read'];
    const before = structuredClone(db.workspaces.get(workspaceId));
    await expect(repo.execute(subject, workspaceId, { requestId: 'old-job-write', expectedRevision: opened.revision,
      command: { type: 'order.checklist', payload: { orderId: 'SO-G-2026-018', itemId: 'SO-G-2026-018-check-0', done: true } } } as any)).rejects.toMatchObject({ status: 403 });
    expect(db.workspaces.get(workspaceId)).toEqual(before);
    expect(db.receipts.size).toBe(0);
  });
  it('customer handover immediately moves business visibility while leaving company-wide archives readable', async () => {
    const source = db.workspaces.get(workspaceId)!.state;
    const selected = source.orders.find((row: any) => row.id === 'SO-G-2026-017')!;
    if (selected.governance) selected.governance.status = 'approved';
    const subject = actor('demo-buyer');
    vi.spyOn(repo as any, 'reviewSubject').mockResolvedValue({ ...actor('loner'), permissions: auth.users.get('loner')!.permissions });
    expect(await orders('demo-buyer')).toContain(selected.id);
    await repo.execute(actor('boss'), workspaceId, { requestId: 'customer-transfer', expectedRevision: 0,
      command: { type: 'handover.customer', payload: { customerId: selected.customerId, toUserId: 'loner', reason: '调岗交接', orderIds: [selected.id] } } });
    expect(await orders('loner')).toContain(selected.id);
    expect(await orders('demo-buyer')).not.toContain(selected.id);
    expect((await repo.get(subject, workspaceId)).state.customers.map(row => row.id)).toContain(selected.customerId);
    const before = structuredClone(db.workspaces.get(workspaceId)), receipts = db.receipts.size;
    await expect(repo.execute(subject, workspaceId, { requestId: 'old-owner-write', expectedRevision: before.revision,
      command: { type: 'order.checklist', payload: { orderId: selected.id, itemId: `${selected.id}-check-0`, done: true } } } as any)).rejects.toMatchObject({ status: 404 });
    expect(db.workspaces.get(workspaceId)).toEqual(before);
    expect(db.receipts.size).toBe(receipts);
  });
  it.each([
    ['handover.customer', 'relations:write'], ['handover.customer', 'orders:read'],
    ['handover.account', 'products:write'], ['handover.account', 'suppliers:read'],
  ])('%s rejects an active recipient missing %s without changing ownership, tasks or receipts', async (type, missing) => {
    const source = db.workspaces.get(workspaceId)!.state;
    for (const order of source.orders) if (order.ownerId === 'demo-buyer' && order.governance) order.governance.status = 'approved';
    const permissions = ['relations:read', 'relations:write', 'orders:read', 'orders:write', 'products:read', 'products:write', 'suppliers:read', 'suppliers:write', 'risk:read', 'risk:write'].filter(scope => scope !== missing);
    const loadRecipient = vi.spyOn(repo as any, 'reviewSubject').mockResolvedValue({ ...actor('loner'), permissions });
    const command = type === 'handover.customer'
      ? { type, payload: { customerId: 'customer-1', toUserId: 'loner', reason: '调岗', orderIds: ['SO-G-2026-017'] } }
      : { type, payload: { fromUserId: 'demo-buyer', toUserId: 'loner', reason: '离职' } };
    const before = structuredClone(db.workspaces.get(workspaceId)), receipts = db.receipts.size;
    await expect(repo.execute(actor('boss'), workspaceId, { requestId: 'unqualified-recipient', expectedRevision: 0, command } as any)).rejects.toMatchObject({ status: 422, code: 'PRECONDITION' });
    expect(loadRecipient).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ userId: 'boss', companyId: COMPANY }), 'loner', '新负责人');
    expect(db.workspaces.get(workspaceId)).toEqual(before);
    expect(db.receipts.size).toBe(receipts);
    loadRecipient.mockResolvedValue({ ...actor('loner'), permissions: [...permissions, missing] });
    await expect(repo.execute(actor('boss'), workspaceId, { requestId: 'qualified-recipient', expectedRevision: 0, command } as any)).resolves.toMatchObject({ workspace: { revision: 1 } });
  });
  it('rejects writes to records outside the scope and keeps the data unchanged', async () => {
    const before = structuredClone(db.workspaces.get(workspaceId));
    const update = (userId: string, orderId: string) => repo.execute(actor(userId), workspaceId, { requestId: `${userId}-${orderId}`, expectedRevision: 0, command: { type: 'order.checklist', payload: { orderId, itemId: `${orderId}-check-0`, done: false } } as any });
    await expect(update('demo-sales', 'SO-G-2026-017')).rejects.toMatchObject({ status: 404 });
    await expect(update('teammate', 'SO-G-2026-018')).rejects.toMatchObject({ status: 404 });
    expect(db.workspaces.get(workspaceId)).toEqual(before);
    const response = await update('demo-buyer', 'SO-G-2026-017');
    expect(response.receipt.revision).toBe(1);
    expect(response.workspace.state.orders.map(o => o.id)).not.toContain('SO-G-2026-018');
  });
  it('does not expose an out-of-scope credit through document endpoints', async () => {
    const row = db.workspaces.get(workspaceId)!;
    row.state.platform.credits = [{ id: 'private-credit', claimId: 'private-claim', printVersions: [], sourceVersions: [] }];
    await expect(repo.previewCreditDocument(actor('loner'), workspaceId, 'private-credit', 'version')).rejects.toMatchObject({ code: 'CREDIT_DOCUMENT_NOT_FOUND', status: 404 });
    await expect(repo.downloadCreditDocument(actor('loner'), workspaceId, 'private-credit', 'version')).rejects.toMatchObject({ code: 'CREDIT_DOCUMENT_NOT_FOUND', status: 404 });
  });
  it('returns only the visible allocations of a shared receipt in the authenticated workspace', async () => {
    const state: any = db.workspaces.get(workspaceId)!.state;
    state.invoices.push({id:'mine-invoice',orderId:'SO-G-2026-018'}, {id:'private-invoice',orderId:'SO-G-2026-017'});
    state.receipts.push({id:'shared-receipt',code:'SHARED',date:'2026-10-01',payer:'客户',amount:1000,remaining:0,currency:'USD',ref:'private reference',state:'matched'});
    state.allocations.push({id:'mine-allocation',receiptId:'shared-receipt',invoiceId:'mine-invoice',amount:400,currency:'USD'}, {id:'private-allocation',receiptId:'shared-receipt',invoiceId:'private-invoice',amount:600,currency:'USD'});
    const view = (await repo.get(actor('demo-sales'), workspaceId)).state;
    expect(view.receipts.some(row=>row.id==='shared-receipt')).toBe(false);
    expect(view.partialReceipts?.find(row=>row.id==='shared-receipt')).toMatchObject({visibleAllocatedAmount:400,hiddenCount:1});
    expect(view.allocations.some(row=>row.id==='private-allocation')).toBe(false);
    expect(JSON.stringify(view.partialReceipts)).not.toContain('private reference');
  });
  it('rejects generating an original customer statement containing out-of-scope facts before writing a file', async () => {
    const source = db.workspaces.get(workspaceId)!.state as any;
    const customer = source.customers.find((row:any)=>row.ownerId==='demo-buyer');
    source.orders.push({ ...source.orders[0], id:'visible-order', customerId:customer.id, ownerId:'demo-sales' });
    source.orders.push({ ...source.orders[0], id:'private-order', customerId:customer.id, ownerId:'other-person' });
    source.invoices.push({ ...source.invoices[0], id:'private-customer-invoice', orderId:'private-order', customerId:customer.id });
    auth.users.get('demo-sales')!.permissions.push('invoices:write');
    const before=structuredClone(db.workspaces.get(workspaceId));
    await expect(repo.execute(actor('demo-sales'),workspaceId,{requestId:'partial-statement',expectedRevision:0,command:{type:'finance.statement.generate',payload:{customerId:customer.id}} as any})).rejects.toMatchObject({status:403});
    expect(db.workspaces.get(workspaceId)).toEqual(before);
    expect(db.receipts.size).toBe(0);
  });
  it('rejects reattaching an unreadable file to a shared product', async () => {
    const state:any = db.workspaces.get(workspaceId)!.state;
    const fileId = '11111111-2222-4333-8444-555555555555';
    state.files.push({id:fileId,name:'private.pdf',mimeType:'application/pdf',size:10,storageKey:workspaceId+'/'+fileId,createdAt:'2026-10-13T00:00:00Z',uploadedBy:'another'});
    const hiddenPurchase = state.fulfillment.purchases.find((purchase:any)=>purchase.orderId==='SO-G-2026-017');
    expect(hiddenPurchase).toBeTruthy();hiddenPurchase.fileIds=[fileId];
    const product = state.market.products[0];expect(product).toBeTruthy();
    const before=structuredClone(db.workspaces.get(workspaceId));
    await expect(repo.execute(actor('demo-sales'),workspaceId,{requestId:'attach-hidden',expectedRevision:0,command:{type:'market.attachment.set',payload:{kind:'product',id:product.id,fileIds:[fileId]}} as any})).rejects.toMatchObject({status:404});
    expect(db.workspaces.get(workspaceId)).toEqual(before);
  });
  it('rejects linking a private order through a personal calendar entry',async()=>{
    const before=structuredClone(db.workspaces.get(workspaceId));
    await expect(repo.execute(actor('demo-sales'),workspaceId,{requestId:'calendar-hidden-source',expectedRevision:0,command:{type:'calendar.save',payload:{title:'Reminder',date:'2026-10-13',time:'12:00',note:'',target:{view:'orders/detail',id:'SO-G-2026-017'}}}} as any)).rejects.toMatchObject({status:404});
    expect(db.workspaces.get(workspaceId)).toEqual(before);
  });
  it.each(['market.customer.update','customer.update'])('does not let a salesperson acquire another customer’s scope through %s',async(type)=>{
    const state=db.workspaces.get(workspaceId)!.state, customer=state.customers.find((row:any)=>row.ownerId==='demo-buyer');
    expect(customer).toBeTruthy();const before=structuredClone(db.workspaces.get(workspaceId));
    await expect(repo.execute(actor('demo-sales'),workspaceId,{requestId:'take-customer',expectedRevision:0,command:{type,payload:{id:customer.id,patch:{ownerId:'demo-sales'}}}} as any)).rejects.toMatchObject({status:404});
    expect(db.workspaces.get(workspaceId)).toEqual(before);
  });
  it('keeps customer archives readable company-wide but limits maintenance to the responsible scope',async()=>{
    const state=db.workspaces.get(workspaceId)!.state, other=state.customers.find((row:any)=>row.ownerId==='demo-buyer')!, mine=state.customers.find((row:any)=>row.ownerId==='demo-sales')!;
    await expect(repo.execute(actor('demo-sales'),workspaceId,{requestId:'edit-other-customer',expectedRevision:0,command:{type:'market.customer.update',payload:{id:other.id,patch:{city:'changed'}}}} as any)).rejects.toMatchObject({status:404});
    const saved=await repo.execute(actor('demo-sales'),workspaceId,{requestId:'edit-own-customer',expectedRevision:0,command:{type:'market.customer.update',payload:{id:mine.id,patch:{city:'Updated city'}}}} as any);
    expect(saved.workspace.state.customers.find(row=>row.id===mine.id)?.city).toBe('Updated city');
  });
  it('a line supervisor adds its managed line to existing department access', async () => {
    const row: any = db.workspaces.get(workspaceId);
    row.state.memberGroups = [{ userId: 'head', name: 'head', groups: ['fabric'], updatedAt: '', updatedBy: 'boss' }, { userId: 'demo-sales', name: 'demo-sales', groups: ['garment'], updatedAt: '', updatedBy: 'boss' }];
    expect(await orders('head')).toContain(F1);
    expect(await orders('head')).not.toContain('SO-G-2026-018');
    (db.workspaces.get(workspaceId) as any).state.memberGroups[0].groups = ['garment'];
    expect(await orders('head')).toEqual(expect.arrayContaining(['SO-G-2026-018', 'SO-G-2026-015', 'SO-G-2026-009']));
    expect(await orders('head')).not.toContain(F1);
    // 管理业务线只对主管权限生效；业务员设置了也不扩大范围。
    expect(await orders('demo-sales')).not.toContain('SO-G-2026-017');
  });
  it('provides only resolved own-group references without exposing scope configuration', async () => {
    const view = await repo.get(actor('teammate'), workspaceId);
    expect(view.state.teamScopes).toBeUndefined();
    expect(view.access?.teamViews).toEqual({'team-lune': expect.arrayContaining([{kind:'order',id:'SO-G-2026-012'}])});
    expect(JSON.stringify(view.access?.teamViews)).not.toContain('customer-2');
    expect((await repo.get(actor('loner'), workspaceId)).access?.teamViews).toEqual({});
    db.teamMembers[0].leftAt = new Date();
    expect((await repo.get(actor('teammate'), workspaceId)).access?.teamViews).toEqual({});
  });
  it('hides files referenced only by records outside the scope', async () => {
    const full = (await repo.get(actor('boss'), workspaceId)).state.files.length, scoped = (await repo.get(actor('loner'), workspaceId)).state.files.length;
    expect(scoped).toBeLessThan(full);
  });
});


describe('read-only exits use the current repository projection', () => {
  it.each(['demo-sales', 'teammate', 'head', 'loner'])('%s cannot discover hidden orders by query count, reference, or MCP get', async userId => {
    const subject = actor(userId), first = await repo.getForAgent(subject, workspaceId);
    const before = agentQuery(first.workspace.state, first.actor, { type: 'order', limit: 1 });
    const source = db.workspaces.get(workspaceId)!.state;
    source.orders.push({ ...source.orders[0], id: 'outside-order', code: 'PRIVATE-ORDER-98765', customerId: 'outside-customer', ownerId: 'outside-user' });
    const current = await repo.getForAgent(subject, workspaceId);
    expect(agentQuery(current.workspace.state, current.actor, { type: 'order', limit: 1 })).toEqual(before);
    expect(agentQuery(current.workspace.state, current.actor, { q: 'PRIVATE-ORDER-98765' }).total).toBe(0);
    const errorOf = (id: string) => { try { agentGet(current.workspace.state, current.actor, 'order', id); } catch (error) { return error; } };
    expect(errorOf('outside-order')).toMatchObject({ code: 'NOT_FOUND', status: 404, message: (errorOf('never-existed') as Error).message });
    expect(() => agentRelated(current.workspace.state, current.actor, 'order', 'outside-order')).toThrow('不存在');
    const call = async (id: string) => handleMcpMessage(repo, subject, { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'bambook_get', arguments: { workspaceId, type: 'order', id } } }, error => (error as Error).message);
    expect(await call('outside-order')).toEqual(await call('never-existed'));
    const response: any = await handleMcpMessage(repo, subject, { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'bambook_query', arguments: { workspaceId, type: 'order', limit: 1 } } }, error => (error as Error).message);
    expect(response.result.structuredContent).toMatchObject(before);
  });

  it.each(['demo-sales', 'teammate', 'head', 'loner'])('%s sends only visible AI source facts and counts, and rejects hidden citations like missing ones', async userId => {
    const subject = actor(userId), complete = vi.fn(async (_input: any) => '只读建议');
    const deps = { complete, providers: () => [], subscription: () => ({ connected: true, model: 'test-model' }) };
    const request = async (sourceIds: string[]) => {
      const current = await repo.getForAssistant(subject, workspaceId);
      return runMistAssistant({ ...current, body: { message: '请核对来源', sourceIds } }, deps);
    };
    await request([]);
    const before = complete.mock.calls.at(-1)![0].messages[0].content;
    const source = db.workspaces.get(workspaceId)!.state;
    source.orders.push({ ...source.orders[0], id: 'outside-ai', code: 'PRIVATE-AI-98765', customerId: 'outside-customer', ownerId: 'outside-user' });
    await request([]);
    expect(complete.mock.calls.at(-1)![0].messages[0].content).toBe(before);
    complete.mockClear();
    for (const id of ['outside-ai', 'never-existed', 'another-company-id']) await expect(request(['orders:' + id])).rejects.toMatchObject({ status: 404, code: 'SOURCE_NOT_FOUND', message: '选择的业务来源已不存在，请刷新后重选' });
    expect(complete).not.toHaveBeenCalled();
    const view = await repo.getForAssistant(subject, workspaceId), visible = view.workspace.state.orders[0];
    if (visible) {
      const result = await request(['orders:' + visible.id]);
      expect(result.sources).toEqual([{ id: 'orders:' + visible.id, entityId: visible.id, label: visible.code, view: 'orders/detail' }]);
      expect(JSON.stringify(complete.mock.calls.at(-1)![0])).not.toContain('PRIVATE-AI-98765');
    }
  });

  it('hides an out-of-scope sample request notification, including its title and attachment', async () => {
    const state = db.workspaces.get(workspaceId)!.state;
    (state.sampleRequests ??= []).push({ id: 'private-sample', code: 'SR-PRIVATE', requesterId: 'demo-buyer', customerId: 'customer-1' } as any);
    // Addressed to both, so the row scope (not the recipient filter) is what hides it from the out-of-scope salesperson.
    state.notifications.push({ id: 'sample-notice', recipientIds: ['demo-buyer', 'demo-sales'], title: '财务驳回样品费 SR-PRIVATE 98765 USD', detail: 'private sample terms', at: '', readAt: null, target: { view: 'samples', section: 'requests', id: 'private-sample' } });
    state.files.push({ id: 'sample-file', name: 'private sample terms.pdf', uploadedBy: 'demo-sales', size: 10, mimeType: 'application/pdf', storageKey: 'test/sample', createdAt: '' } as any);
    state.invoices.push({ id: 'sample-invoice', code: 'SI-PRIVATE', sampleRequestId: 'private-sample', fileIds: ['sample-file'] } as any);
    const view = (await repo.get(actor('demo-sales'), workspaceId)).state;
    expect(view.sampleRequests.some(row => row.id === 'private-sample')).toBe(false);
    expect(view.notifications.some(row => row.id === 'sample-notice')).toBe(false);
    expect(view.files.some(row => row.id === 'sample-file')).toBe(false);
    await expect(repo.download(actor('demo-sales'), workspaceId, 'sample-file')).rejects.toMatchObject({ status: 404, code: 'FILE_NOT_FOUND' });
    expect((await repo.get(actor('demo-buyer'), workspaceId)).state.notifications.some(row => row.id === 'sample-notice')).toBe(true);
  });

  it('does not let a finance reader without tax-base permission download a tax original', async () => {
    const state = db.workspaces.get(workspaceId)!.state, id = randomUUID();
    state.files.push({ id, name: 'vat-original.pdf', uploadedBy: 'finance', size: 10, mimeType: 'application/pdf', storageKey: workspaceId + '/' + id, createdAt: '' });
    (state.payables ??= {} as any).bills = [{ id: 'tax-bill', invoiceType: 'vat-special', taxAmount: 13000, fileIds: [id] } as any];
    const permissions = auth.users.get('finance')!.permissions;
    auth.users.get('finance')!.permissions = permissions.filter(p => p !== 'sensitive:tax_base');
    const read = vi.spyOn(MistPrivateFiles.prototype, 'read').mockResolvedValue(Buffer.from('tax original'));
    try {
      expect((await repo.get(actor('finance'), workspaceId)).state.files.some(file => file.id === id)).toBe(false);
      await expect(repo.download(actor('finance'), workspaceId, id)).rejects.toMatchObject({ status: 404, code: 'FILE_NOT_FOUND' });
      expect(read).not.toHaveBeenCalled();
      auth.users.get('finance')!.permissions.push('sensitive:tax_base');
      expect((await repo.download(actor('finance'), workspaceId, id)).bytes.toString()).toBe('tax original');
      expect(read).toHaveBeenCalledTimes(1);
    } finally { read.mockRestore(); }
  });

  it('denies hidden, missing and other-company file ids before reading any bytes', async () => {
    const state = db.workspaces.get(workspaceId)!.state;
    const file = { id: 'private-file', name: 'private.pdf', uploadedBy: 'demo-sales', size: 10, mimeType: 'application/pdf', storageKey: 'test/private', createdAt: '' };
    state.files.push(file);
    state.orders.find(row => row.id === 'SO-G-2026-017')!.fileIds = [file.id];
    const read = vi.spyOn(MistPrivateFiles.prototype, 'read');
    try {
      for (const id of [file.id, 'other-company-file', 'missing-file']) await expect(repo.download(actor('demo-sales'), workspaceId, id)).rejects.toMatchObject({ status: 404, code: 'FILE_NOT_FOUND' });
      for (const method of ['getForAgent', 'getForAssistant'] as const) await expect(repo[method]({ ...actor('demo-sales'), companyId: '22222222-2222-4222-8222-222222222222' }, workspaceId)).rejects.toMatchObject({ status: 404 });
      await expect(repo.download({ ...actor('demo-sales'), companyId: '22222222-2222-4222-8222-222222222222' }, workspaceId, file.id)).rejects.toMatchObject({ status: 404 });
      expect(read).not.toHaveBeenCalled();
    } finally { read.mockRestore(); }
  });
});


describe('weekly archives keep the caller business projection', () => {
  const weekStart = '2026-10-05';
  beforeEach(() => { const raw=db.workspaces.get(workspaceId)!.state; raw.orders.find((order:any)=>order.ownerId==='demo-buyer')!.createdAt='2026-10-07T01:00:00Z'; });
  it('generates from the same allowed state as the live report, ignoring client report data', async () => {
    const visible = await repo.get(actor('head'), workspaceId);
    const expected = teamWeeklyReport(visible.state, visible.state.members as any, { id: 'head', owner: false }, weekStart, '2026-10-13');
    await repo.execute(actor('head'), workspaceId, { requestId: randomUUID(), expectedRevision: 0,
      command: { type: 'team.weekly.archive', payload: { weekStart, report: { totals: { newOrders: 999999 } } } } as any });
    const raw = db.workspaces.get(workspaceId)!.state as any;
    expect(raw.teamReports[0].report.totals).toEqual(expected.totals);
    expect(raw.orders.map((o: any) => o.id).sort()).toEqual([...ALL_ORDERS].sort());
    expect(raw.teamReports[0].readProof).toMatchObject({ version: 1, workspaceId, companyId: COMPANY, generatedById: 'head', weekStart });
  });
  it('does not expose another supervisor full-company aggregate outside the current allowed records', async () => {
    await repo.execute(actor('boss'), workspaceId, { requestId: randomUUID(), expectedRevision: 0, command: { type: 'team.weekly.archive', payload: { weekStart } } });
    const limited = await repo.get(actor('head'), workspaceId);
    expect((limited.state as any).teamReports?.some((r: any) => r.generatedById === 'boss' && r.report)).toBe(false);
  });
  it('keeps a frozen own report readable as data grows, hides its body on scope loss, and restores it when access returns', async () => {
    await repo.execute(actor('head'), workspaceId, { requestId: randomUUID(), expectedRevision: 0, command: { type: 'team.weekly.archive', payload: { weekStart } } });
    const raw = db.workspaces.get(workspaceId)!.state as any, original = structuredClone(raw.teamReports[0]);
    const before = await repo.get(actor('head'), workspaceId); expect((before.state as any).teamReports[0].report).toEqual(original.report);
    const extra = structuredClone(raw.orders.find((o: any) => o.ownerId === 'demo-buyer')); extra.id = 'new-visible-order'; raw.orders.push(extra);
    const grown = await repo.get(actor('head'), workspaceId); expect((grown.state as any).teamReports[0].report).toEqual(original.report);
    db.departments.find(d => d.id === 'sales-dept')!.headId = null;
    const lost = await repo.get(actor('head'), workspaceId), record = (lost.state as any).teamReports.find((r: any) => r.id === original.id);
    expect(record).toMatchObject({ id: original.id, weekStart, unavailable: true }); expect(record.report).toBeUndefined(); expect(record.text).toBeUndefined();
    db.departments.find(d => d.id === 'sales-dept')!.headId = 'head';
    const restored = await repo.get(actor('head'), workspaceId); expect((restored.state as any).teamReports[0].report).toEqual(original.report);
    expect(raw.teamReports[0]).toEqual(original);
  });
  it('withholds immutable values after a source-read permission is revoked, without losing archive identity', async () => {
    await repo.execute(actor('head'), workspaceId, {requestId:randomUUID(),expectedRevision:0,command:{type:'team.weekly.archive',payload:{weekStart}}});
    const raw=db.workspaces.get(workspaceId)!.state as any,original=structuredClone(raw.teamReports[0]),grants=[...auth.users.get('head')!.permissions];
    expect(original.readProof.permissions).toContain('orders:read');auth.users.get('head')!.permissions=grants.filter(p=>p!=='orders:read');
    const denied=await repo.get(actor('head'),workspaceId),record=(denied.state as any).teamReports[0];
    expect(record).toMatchObject({id:original.id,unavailable:true});expect(Object.keys(record).sort()).toEqual(['generatedAt','generatedBy','generatedById','id','scope','unavailable','weekEnd','weekStart'].sort());
    auth.users.get('head')!.permissions=grants;const restored=await repo.get(actor('head'),workspaceId);
    expect((restored.state as any).teamReports[0].report).toEqual(original.report);expect((restored.state as any).teamReports[0].readProof).toBeUndefined();expect(raw.teamReports[0]).toEqual(original);
  });
  it('does not infer historical sources for an old unbound scoped archive or allow duplicate regeneration', async () => {
    await repo.execute(actor('head'),workspaceId,{requestId:randomUUID(),expectedRevision:0,command:{type:'team.weekly.archive',payload:{weekStart}}});
    const raw=db.workspaces.get(workspaceId)!.state as any;delete raw.teamReports[0].readProof;const original=structuredClone(raw.teamReports[0]);
    const view=await repo.get(actor('head'),workspaceId);expect((view.state as any).teamReports[0]).toMatchObject({id:original.id,unavailable:true});
    await expect(repo.execute(actor('head'),workspaceId,{requestId:randomUUID(),expectedRevision:1,command:{type:'team.weekly.archive',payload:{weekStart}}})).rejects.toMatchObject({code:'CONFLICT'});
    expect(raw.teamReports).toEqual([original]);
  });
  it('binds new read proof to the real workspace, company, author and version rather than treating malformed proof as legacy', async () => {
    await repo.execute(actor('head'),workspaceId,{requestId:randomUUID(),expectedRevision:0,command:{type:'team.weekly.archive',payload:{weekStart}}});
    const raw=db.workspaces.get(workspaceId)!.state as any,proof=structuredClone(raw.teamReports[0].readProof);
    for(const change of [{workspaceId:randomUUID()},{companyId:randomUUID()},{generatedById:'boss'},{version:'1'},{permissions:['*']}]){
      raw.teamReports[0].readProof={...proof,...change};const view=await repo.get(actor('head'),workspaceId);
      expect((view.state as any).teamReports[0]).toMatchObject({unavailable:true});expect((view.state as any).teamReports[0].report).toBeUndefined();
    }
    raw.teamReports[0].readProof=proof;
  });

  it('uses the same trusted source when a human confirms an Agent weekly proposal', async () => {
    const grants=auth.users.get('head')!.permissions;for(const scope of ['ai:chat','ai:write:medium'])if(!grants.includes(scope))grants.push(scope);
    const visible=await repo.get(actor('head'),workspaceId),expected=teamWeeklyReport(visible.state,visible.state.members as any,{id:'head',owner:false},weekStart,'2026-10-13');
    const raw=db.workspaces.get(workspaceId)!.state as any;
    raw.agentProposals=[{id:'weekly-agent-proposal',ownerId:'head',owner:'head',state:'pending',risk:'medium',createdAt:'2026-10-13T01:00:00Z',summary:['生成可见范围周报'],command:{type:'team.weekly.archive',payload:{weekStart}}}];
    await repo.execute(actor('head'),workspaceId,{requestId:randomUUID(),expectedRevision:0,command:{type:'agent.proposal.confirm',payload:{id:'weekly-agent-proposal'}}});
    const after=db.workspaces.get(workspaceId)!.state as any;
    expect(after.teamReports[0].report.totals).toEqual(expected.totals);expect(after.teamReports[0].readProof).toMatchObject({workspaceId,companyId:COMPANY,generatedById:'head'});
    expect(after.agentProposals[0].state).toBe('confirmed');
  });

});

describe('contact.delete and market.lead.convertToCrm enforce customer and lead scope', () => {
  it('blocks cross-scope contact.delete with 404 and syncs market.relations contacts on authorized deletion', async () => {
    const raw = db.workspaces.get(workspaceId)!.state as any;
    raw.contacts.push(
      { id: 'c-own', customerId: 'customer-0', name: 'Own Contact', role: 'Buyer', email: 'own@example.com' },
      { id: 'c-other', customerId: 'customer-1', name: 'Other Contact', role: 'Buyer', email: 'other@example.com' },
    );
    raw.market.relations = raw.market.relations || [];
    raw.market.relations.push(
      { id: 'rel-own', kind: 'customer', customerId: 'customer-0', contacts: [{ id: 'c-own', name: 'Own Contact', role: 'Buyer', email: 'own@example.com' }], updatedAt: '' },
      { id: 'rel-other', kind: 'customer', customerId: 'customer-1', contacts: [{ id: 'c-other', name: 'Other Contact', role: 'Buyer', email: 'other@example.com' }], updatedAt: '' },
    );
    const before = structuredClone(raw);
    await expect(repo.execute(actor('demo-sales'), workspaceId, {
      requestId: randomUUID(), expectedRevision: 0, command: { type: 'contact.delete', payload: { id: 'c-other' } },
    })).rejects.toMatchObject({ status: 404 });
    expect(db.workspaces.get(workspaceId)!.state).toEqual(before);

    await repo.execute(actor('demo-sales'), workspaceId, {
      requestId: randomUUID(), expectedRevision: 0, command: { type: 'contact.delete', payload: { id: 'c-own' } },
    });
    const after = db.workspaces.get(workspaceId)!.state as any;
    expect(after.contacts.some((c: any) => c.id === 'c-own')).toBe(false);
    expect(after.market.relations.find((r: any) => r.id === 'rel-own').contacts).toEqual([]);
    expect(after.contacts.some((c: any) => c.id === 'c-other')).toBe(true);
    expect(after.market.relations.find((r: any) => r.id === 'rel-other').contacts).toHaveLength(1);
  });

  it('requires marketing:write and enforces lead/customer scope on market.lead.convertToCrm', async () => {
    const raw = db.workspaces.get(workspaceId)!.state as any;
    raw.market.leads.push(
      { id: 'lead-own', company: 'Own Lead Co', contact: 'Amy', email: 'amy@own.test', source: 'show', status: 'New', owner: 'demo-sales', ownerId: 'demo-sales', note: '', fileIds: [], updated: '2026-10-13' },
      { id: 'lead-other', company: 'Other Lead Co', contact: 'Bob', email: 'bob@other.test', source: 'show', status: 'New', owner: 'demo-buyer', ownerId: 'demo-buyer', note: '', fileIds: [], updated: '2026-10-13' },
    );
    const salesGrants = auth.users.get('demo-sales')!.permissions;
    const prevGrants = [...salesGrants];
    try {
      auth.users.get('demo-sales')!.permissions = prevGrants.filter(p => p !== 'marketing:write');
      await expect(repo.execute(actor('demo-sales'), workspaceId, {
        requestId: randomUUID(), expectedRevision: 0,
        command: { type: 'market.lead.convertToCrm', payload: { id: 'lead-own', createOpportunity: false } },
      })).rejects.toMatchObject({ status: 403 });

      auth.users.get('demo-sales')!.permissions = [...prevGrants, 'marketing:write'];
      await expect(repo.execute(actor('demo-sales'), workspaceId, {
        requestId: randomUUID(), expectedRevision: 0,
        command: { type: 'market.lead.convertToCrm', payload: { id: 'lead-other', createOpportunity: false } },
      })).rejects.toMatchObject({ status: 404 });

      await expect(repo.execute(actor('demo-sales'), workspaceId, {
        requestId: randomUUID(), expectedRevision: 0,
        command: { type: 'market.lead.convertToCrm', payload: { id: 'lead-own', customerId: 'customer-1', createOpportunity: false } },
      })).rejects.toMatchObject({ status: 404 });

      const ok = await repo.execute(actor('demo-sales'), workspaceId, {
        requestId: randomUUID(), expectedRevision: 0,
        command: { type: 'market.lead.convertToCrm', payload: { id: 'lead-own', customerId: 'customer-0', createOpportunity: false } },
      });
      expect(ok.receipt.result).toMatchObject({ customerId: 'customer-0' });
    } finally {
      auth.users.get('demo-sales')!.permissions = prevGrants;
    }
  });

  it('Wave 95 B1: blocks direct Converted transitions without relations:write and enforces lead scope on lead/showLead transition', async () => {
    const raw = db.workspaces.get(workspaceId)!.state as any;
    raw.market.leads.push(
      { id: 'lead-b1-own', name: 'Amy', company: 'Own Lead Co', demand: '样布', source: 'show', parentId: 'show-1', customerId: '', followUpDate: '2026-11-01', estimatedValue: '100', actualValue: '0', currency: 'USD', status: 'New', convertedAt: null, owner: 'demo-sales', ownerId: 'demo-sales', note: '跟进', fileIds: [], createdAt: '2026-10-13T00:00:00.000Z', updatedAt: '2026-10-13T00:00:00.000Z' },
      { id: 'lead-b1-camp', name: 'Cat', company: 'Camp Lead Co', demand: '色卡', source: 'campaign', parentId: 'camp-1', customerId: '', followUpDate: '2026-11-01', estimatedValue: '200', actualValue: '0', currency: 'USD', status: 'New', convertedAt: null, owner: 'demo-sales', ownerId: 'demo-sales', note: '跟进', fileIds: [], createdAt: '2026-10-13T00:00:00.000Z', updatedAt: '2026-10-13T00:00:00.000Z' },
      { id: 'lead-b1-other', name: 'Bob', company: 'Other Lead Co', demand: '打样', source: 'show', parentId: 'show-1', customerId: '', followUpDate: '2026-11-01', estimatedValue: '300', actualValue: '0', currency: 'USD', status: 'New', convertedAt: null, owner: 'demo-buyer', ownerId: 'demo-buyer', note: '他人线索', fileIds: [], createdAt: '2026-10-13T00:00:00.000Z', updatedAt: '2026-10-13T00:00:00.000Z' },
    );
    const salesGrants = auth.users.get('demo-sales')!.permissions;
    const prevGrants = [...salesGrants];
    try {
      auth.users.get('demo-sales')!.permissions = ['marketing:write', 'seasons:write'];
      const before = structuredClone({
        followUps: raw.crm.followUps,
        tasks: raw.tasks,
        events: raw.events,
        leads: raw.market.leads,
      });

      // 仅有 marketing:write / seasons:write（无 relations:write）直调 Converted 一律 403 且无副作用
      await expect(repo.execute(actor('demo-sales'), workspaceId, {
        requestId: randomUUID(), expectedRevision: 0,
        command: { type: 'market.lead.transition', payload: { id: 'lead-b1-camp', status: 'Converted', customerId: 'customer-0', actualValue: '200', note: '越权' } },
      })).rejects.toMatchObject({ status: 403 });
      await expect(repo.execute(actor('demo-sales'), workspaceId, {
        requestId: randomUUID(), expectedRevision: 0,
        command: { type: 'market.showLead.transition', payload: { id: 'lead-b1-own', status: 'Converted', customerId: 'customer-0', actualValue: '100', note: '越权' } },
      })).rejects.toMatchObject({ status: 403 });
      expect({
        followUps: raw.crm.followUps,
        tasks: raw.tasks,
        events: raw.events,
        leads: raw.market.leads,
      }).toEqual(before);

      // 受行级范围限制的账号无法越权流转他人线索（即使是非 Converted 状态）
      await expect(repo.execute(actor('demo-sales'), workspaceId, {
        requestId: randomUUID(), expectedRevision: 0,
        command: { type: 'market.lead.transition', payload: { id: 'lead-b1-other', status: 'Lost', note: '越权改他人线索' } },
      })).rejects.toMatchObject({ status: 404 });
      await expect(repo.execute(actor('demo-sales'), workspaceId, {
        requestId: randomUUID(), expectedRevision: 0,
        command: { type: 'market.showLead.transition', payload: { id: 'lead-b1-other', status: 'Following', note: '越权改他人展会线索' } },
      })).rejects.toMatchObject({ status: 404 });

      // 本人线索正常非转化流转仍允许
      await repo.execute(actor('demo-sales'), workspaceId, {
        requestId: randomUUID(), expectedRevision: 0,
        command: { type: 'market.showLead.transition', payload: { id: 'lead-b1-own', status: 'Following', note: '正常跟进' } },
      });
      expect(db.workspaces.get(workspaceId)!.state.market.leads.find((l: any) => l.id === 'lead-b1-own').status).toBe('Following');
    } finally {
      auth.users.get('demo-sales')!.permissions = prevGrants;
    }
  });

  it('Wave 95 R2: blocks lead save/attachment hijack, out-of-scope ownerId assignment, and keeps own lead transition working with shared customerId', async () => {
    const raw = db.workspaces.get(workspaceId)!.state as any;
    raw.market.shows = raw.market.shows || [];
    if (!raw.market.shows.some((s: any) => s.id === 'show-r2')) {
      raw.market.shows.push({ id: 'show-r2', name: 'R2 展会', location: '上海', seasonId: '', startDate: '2026-10-01', endDate: '2026-10-03', booth: 'A1', attendees: '', cost: '0', currency: 'USD', status: 'Ongoing', fileIds: [], note: '', createdAt: '2026-10-01T00:00:00.000Z', updatedAt: '2026-10-01T00:00:00.000Z' });
    }
    raw.market.campaigns = raw.market.campaigns || [];
    if (!raw.market.campaigns.some((c: any) => c.id === 'camp-r2')) {
      raw.market.campaigns.push({ id: 'camp-r2', code: 'MKT-R2', name: 'R2 活动', type: 'catalog', seasonId: '', showId: '', startDate: '2026-10-01', endDate: '2026-10-31', target: '', budget: '0', actualCost: '0', currency: 'USD', status: 'Active', owner: 'demo-sales', productIds: [], fileIds: [], note: '', createdAt: '2026-10-01T00:00:00.000Z', updatedAt: '2026-10-01T00:00:00.000Z' });
    }
    raw.market.leads.push(
      { id: 'lead-r2-other', name: 'Bob', company: 'Other Co', email: '', phone: '', demand: '打样', source: 'show', parentId: 'show-r2', customerId: '', followUpDate: '2026-11-01', estimatedValue: '300', actualValue: '0', currency: 'USD', status: 'New', convertedAt: null, owner: 'demo-buyer', ownerId: 'demo-buyer', note: '他人线索', fileIds: [], createdAt: '2026-10-13T00:00:00.000Z', updatedAt: '2026-10-13T00:00:00.000Z' },
      { id: 'lead-r2-own-shared-cust', name: 'Eva', company: 'Shared Cust Co', email: '', phone: '', demand: '色卡', source: 'show', parentId: 'show-r2', customerId: 'customer-1', followUpDate: '2026-11-01', estimatedValue: '150', actualValue: '0', currency: 'USD', status: 'New', convertedAt: null, owner: 'demo-sales', ownerId: 'demo-sales', note: '预填他人客户', fileIds: [], createdAt: '2026-10-13T00:00:00.000Z', updatedAt: '2026-10-13T00:00:00.000Z' },
    );
    const salesGrants = auth.users.get('demo-sales')!.permissions;
    const prevGrants = [...salesGrants];
    try {
      auth.users.get('demo-sales')!.permissions = [...new Set([...prevGrants, 'marketing:write', 'seasons:write', 'relations:write'])];
      const baseLeadInput = { name: 'Hijack', company: 'Other Co', email: '', phone: '', demand: '打样', source: 'show', parentId: 'show-r2', customerId: '', followUpDate: '2026-11-01', estimatedValue: '300', currency: 'USD', ownerId: 'demo-sales' };

      // 1) 两步劫持 PoC：save 他人线索改 ownerId 必须 404 且未篡改
      await expect(repo.execute(actor('demo-sales'), workspaceId, {
        requestId: randomUUID(), expectedRevision: 0,
        command: { type: 'market.lead.save', payload: { id: 'lead-r2-other', input: baseLeadInput } },
      })).rejects.toMatchObject({ status: 404 });
      await expect(repo.execute(actor('demo-sales'), workspaceId, {
        requestId: randomUUID(), expectedRevision: 0,
        command: { type: 'market.showLead.save', payload: { id: 'lead-r2-other', input: baseLeadInput } },
      })).rejects.toMatchObject({ status: 404 });
      await expect(repo.execute(actor('demo-sales'), workspaceId, {
        requestId: randomUUID(), expectedRevision: 0,
        command: { type: 'market.attachment.set', payload: { kind: 'showLead', id: 'lead-r2-other', fileIds: [] } },
      })).rejects.toMatchObject({ status: 404 });
      await expect(repo.execute(actor('demo-sales'), workspaceId, {
        requestId: randomUUID(), expectedRevision: 0,
        command: { type: 'market.attachment.set', payload: { kind: 'lead', id: 'lead-r2-other', fileIds: [] } },
      })).rejects.toMatchObject({ status: 404 });
      expect(db.workspaces.get(workspaceId)!.state.market.leads.find((l: any) => l.id === 'lead-r2-other').ownerId).toBe('demo-buyer');

      // 2) 新建或编辑本人线索把 ownerId 指给范围外成员必须 403
      await expect(repo.execute(actor('demo-sales'), workspaceId, {
        requestId: randomUUID(), expectedRevision: 0,
        command: { type: 'market.lead.save', payload: { input: { ...baseLeadInput, source: 'campaign', parentId: 'camp-r2', ownerId: 'demo-buyer' } } },
      })).rejects.toMatchObject({ status: 403 });
      await expect(repo.execute(actor('demo-sales'), workspaceId, {
        requestId: randomUUID(), expectedRevision: 0,
        command: { type: 'market.showLead.save', payload: { id: 'lead-r2-own-shared-cust', input: { ...baseLeadInput, customerId: 'customer-1', ownerId: 'demo-buyer' } } },
      })).rejects.toMatchObject({ status: 403 });
      expect(db.workspaces.get(workspaceId)!.state.market.leads.find((l: any) => l.id === 'lead-r2-own-shared-cust').ownerId).toBe('demo-sales');

      // 3) save 改绑他人 customerId 必须 404
      await expect(repo.execute(actor('demo-sales'), workspaceId, {
        requestId: randomUUID(), expectedRevision: 0,
        command: { type: 'market.lead.save', payload: { input: { ...baseLeadInput, source: 'campaign', parentId: 'camp-r2', customerId: 'customer-1' } } },
      })).rejects.toMatchObject({ status: 404 });

      // 4) 归属本人但预填他人 customerId 的线索，普通 transition 正常通过，但 convertToCrm 仍 404 拒绝
      await repo.execute(actor('demo-sales'), workspaceId, {
        requestId: randomUUID(), expectedRevision: 0,
        command: { type: 'market.showLead.transition', payload: { id: 'lead-r2-own-shared-cust', status: 'Following', note: '预填共享客户仍可跟进' } },
      });
      expect(db.workspaces.get(workspaceId)!.state.market.leads.find((l: any) => l.id === 'lead-r2-own-shared-cust').status).toBe('Following');
      await expect(repo.execute(actor('demo-sales'), workspaceId, {
        requestId: randomUUID(), expectedRevision: 0,
        command: { type: 'market.lead.convertToCrm', payload: { id: 'lead-r2-own-shared-cust', createOpportunity: false } },
      })).rejects.toMatchObject({ status: 404 });
    } finally {
      auth.users.get('demo-sales')!.permissions = prevGrants;
    }
  });

  it('W126: unassigned lead (ownerId empty) remains claimable by row-scoped sales (L97), while still blocking out-of-scope ownerId/customerId', async () => {
    const raw = db.workspaces.get(workspaceId)!.state as any;
    raw.market.shows = raw.market.shows || [];
    if (!raw.market.shows.some((s: any) => s.id === 'show-w126')) {
      raw.market.shows.push({ id: 'show-w126', name: 'W126 展会', location: '上海', seasonId: '', startDate: '2026-10-01', endDate: '2026-10-03', booth: 'B2', attendees: '', cost: '0', currency: 'USD', status: 'Ongoing', fileIds: [], note: '', createdAt: '2026-10-01T00:00:00.000Z', updatedAt: '2026-10-01T00:00:00.000Z' });
    }
    raw.market.leads.push(
      { id: 'lead-w126-unowned', name: 'Mia', company: 'Unowned Pool Co', email: 'mia@pool.test', phone: '', demand: '面料打样', source: 'show', parentId: 'show-w126', customerId: '', followUpDate: '2026-11-01', estimatedValue: '500', actualValue: '0', currency: 'USD', status: 'New', convertedAt: null, ownerId: '', owner: '', note: '共享线索池', fileIds: [], createdAt: '2026-10-13T00:00:00.000Z', updatedAt: '2026-10-13T00:00:00.000Z' },
      { id: 'lead-w126-unowned-other-cust', name: 'Leo', company: 'Other Cust Lead', email: '', phone: '', demand: '色卡', source: 'show', parentId: 'show-w126', customerId: 'customer-1', followUpDate: '2026-11-01', estimatedValue: '200', actualValue: '0', currency: 'USD', status: 'New', convertedAt: null, ownerId: '', owner: '', note: '', fileIds: [], createdAt: '2026-10-13T00:00:00.000Z', updatedAt: '2026-10-13T00:00:00.000Z' },
    );
    const salesGrants = auth.users.get('demo-sales')!.permissions;
    const prevGrants = [...salesGrants];
    try {
      // 仅持 relations:write + marketing:write + seasons:write（模拟受限业务员）
      auth.users.get('demo-sales')!.permissions = [...new Set([...prevGrants, 'marketing:write', 'seasons:write', 'relations:write'])];
      const snapshotBefore = structuredClone({
        leads: db.workspaces.get(workspaceId)!.state.market.leads,
        customers: db.workspaces.get(workspaceId)!.state.customers,
      });
      // 1) 无主线索仍不可指派给范围外成员（403）
      await expect(repo.execute(actor('demo-sales'), workspaceId, {
        requestId: randomUUID(), expectedRevision: 0,
        command: { type: 'market.showLead.save', payload: { id: 'lead-w126-unowned', input: { name: 'Mia', company: 'Unowned Pool Co', email: '', phone: '', demand: '面料打样', source: 'show', parentId: 'show-w126', customerId: '', followUpDate: '2026-11-01', estimatedValue: '500', currency: 'USD', ownerId: 'demo-buyer' } } },
      })).rejects.toMatchObject({ status: 403 });
      // 2) 无主但预填他人客户的线索不可转入 CRM（404）
      await expect(repo.execute(actor('demo-sales'), workspaceId, {
        requestId: randomUUID(), expectedRevision: 0,
        command: { type: 'market.lead.convertToCrm', payload: { id: 'lead-w126-unowned-other-cust', opportunity: null } },
      })).rejects.toMatchObject({ status: 404 });
      // 失败的 403/404 请求不得产生任何副作用
      expect({
        leads: db.workspaces.get(workspaceId)!.state.market.leads,
        customers: db.workspaces.get(workspaceId)!.state.customers,
      }).toEqual(snapshotBefore);
      // 3) 无主且未绑定他人客户的线索可正常转入 CRM，新客户归属当前操作人（保留 L97 流程）
      const ok = await repo.execute(actor('demo-sales'), workspaceId, {
        requestId: randomUUID(), expectedRevision: 0,
        command: { type: 'market.lead.convertToCrm', payload: { id: 'lead-w126-unowned', opportunity: null } },
      });
      const newCustId = ok.receipt.result.customerId;
      expect(db.workspaces.get(workspaceId)!.state.customers.find((c: any) => c.id === newCustId).ownerId).toBe('demo-sales');

      // 4) 过期 expectedRevision 在同一线索被并发更新后必须返回 409 REVISION_CONFLICT 且无新建客户副作用
      (db.workspaces.get(workspaceId)!.state as any).market.leads.push(
        { id: 'lead-w126-race', name: 'Eva', company: 'Race Co', email: 'eva@race.test', phone: '', demand: '色卡', source: 'show', parentId: 'show-w126', customerId: '', followUpDate: '2026-11-01', estimatedValue: '300', actualValue: '0', currency: 'USD', status: 'New', convertedAt: null, ownerId: 'demo-sales', owner: 'demo-sales', note: '', fileIds: [], createdAt: '2026-10-13T00:00:00.000Z', updatedAt: '2026-10-13T00:00:00.000Z' },
      );
      const revBeforeRace = db.workspaces.get(workspaceId)!.revision;
      await repo.execute(actor('demo-sales'), workspaceId, {
        requestId: randomUUID(), expectedRevision: revBeforeRace,
        command: { type: 'market.showLead.transition', payload: { id: 'lead-w126-race', status: 'Following', note: '并发跟进更新' } },
      });
      const customersBeforeConflict = db.workspaces.get(workspaceId)!.state.customers.length;
      await expect(repo.execute(actor('demo-sales'), workspaceId, {
        requestId: randomUUID(), expectedRevision: revBeforeRace,
        command: { type: 'market.lead.convertToCrm', payload: { id: 'lead-w126-race', opportunity: null } },
      })).rejects.toMatchObject({ status: 409, code: 'REVISION_CONFLICT' });
      expect(db.workspaces.get(workspaceId)!.state.customers.length).toBe(customersBeforeConflict);
    } finally {
      auth.users.get('demo-sales')!.permissions = prevGrants;
    }
  });

  it('W131 Pkg-C: blocks mutating unassigned leads bound to other customers and redacts cross-scope duplicate customer names on convertToCrm', async () => {
    const raw = db.workspaces.get(workspaceId)!.state as any;
    raw.market.shows = raw.market.shows || [];
    if (!raw.market.shows.some((s: any) => s.id === 'show-w131')) {
      raw.market.shows.push({ id: 'show-w131', name: 'W131 展会', location: '上海', seasonId: '', startDate: '2026-10-01', endDate: '2026-10-03', booth: 'C3', attendees: '', cost: '0', currency: 'USD', status: 'Ongoing', fileIds: [], note: '', createdAt: '2026-10-01T00:00:00.000Z', updatedAt: '2026-10-01T00:00:00.000Z' });
    }
    raw.customers.push(
      { id: 'cust-w131-priv', code: 'CUS-PRIV-901', name: 'Private Secret Apparel', country: '', city: '', industry: '', ownerId: 'demo-buyer', owner: 'demo-buyer', grade: '', currency: 'USD', terms: '', incoterm: '', categories: '', creditLimit: 0, since: '2026-10-01' },
      { id: 'cust-w131-own', code: 'CUS-OWN-902', name: 'Own Visible Apparel', country: '', city: '', industry: '', ownerId: 'demo-sales', owner: 'demo-sales', grade: '', currency: 'USD', terms: '', incoterm: '', categories: '', creditLimit: 0, since: '2026-10-01' },
    );
    raw.market.leads.push(
      { id: 'lead-w131-unowned-other-cust', name: 'Leo', company: 'Other Bound Co', email: '', phone: '', demand: '色卡', source: 'show', parentId: 'show-w131', customerId: 'customer-1', followUpDate: '2026-11-01', estimatedValue: '200', actualValue: '0', currency: 'USD', status: 'New', convertedAt: null, ownerId: '', owner: '', note: '已预填他人客户', fileIds: [], createdAt: '2026-10-13T00:00:00.000Z', updatedAt: '2026-10-13T00:00:00.000Z' },
      { id: 'lead-w131-unowned-free', name: 'Nora', company: 'Free Pool Co', email: 'nora@free.test', phone: '', demand: '报价', source: 'show', parentId: 'show-w131', customerId: '', followUpDate: '2026-11-01', estimatedValue: '400', actualValue: '0', currency: 'USD', status: 'New', convertedAt: null, ownerId: '', owner: '', note: '自由线索池', fileIds: [], createdAt: '2026-10-13T00:00:00.000Z', updatedAt: '2026-10-13T00:00:00.000Z' },
      { id: 'lead-w131-unowned-own-cust', name: 'Owen', company: 'Own Bound Co', email: '', phone: '', demand: '寄样', source: 'show', parentId: 'show-w131', customerId: 'customer-0', followUpDate: '2026-11-01', estimatedValue: '150', actualValue: '0', currency: 'USD', status: 'New', convertedAt: null, ownerId: '', owner: '', note: '本人客户线索', fileIds: [], createdAt: '2026-10-13T00:00:00.000Z', updatedAt: '2026-10-13T00:00:00.000Z' },
      { id: 'lead-w131-dup-other', name: 'Paul', company: 'private secret apparel', email: 'paul@dup.test', phone: '', demand: '大货', source: 'show', parentId: 'show-w131', customerId: '', followUpDate: '2026-11-01', estimatedValue: '900', actualValue: '0', currency: 'USD', status: 'New', convertedAt: null, ownerId: 'demo-sales', owner: 'demo-sales', note: '', fileIds: [], createdAt: '2026-10-13T00:00:00.000Z', updatedAt: '2026-10-13T00:00:00.000Z' },
      { id: 'lead-w131-dup-own', name: 'Quinn', company: 'own visible apparel', email: 'quinn@dup.test', phone: '', demand: '打样', source: 'show', parentId: 'show-w131', customerId: '', followUpDate: '2026-11-01', estimatedValue: '600', actualValue: '0', currency: 'USD', status: 'New', convertedAt: null, ownerId: 'demo-sales', owner: 'demo-sales', note: '', fileIds: [], createdAt: '2026-10-13T00:00:00.000Z', updatedAt: '2026-10-13T00:00:00.000Z' },
    );
    const salesGrants = auth.users.get('demo-sales')!.permissions;
    const prevGrants = [...salesGrants];
    try {
      auth.users.get('demo-sales')!.permissions = [...new Set([...prevGrants, 'marketing:write', 'seasons:write', 'relations:write'])];
      const snapshotBefore = structuredClone({
        leads: db.workspaces.get(workspaceId)!.state.market.leads,
        customers: db.workspaces.get(workspaceId)!.state.customers,
      });

      // 1) 无主但已绑定他人客户的线索：修改/认领/解绑客户/标流失/改附件/强传本人 customerId 转 CRM 一律 404
      const otherBoundInput = { name: 'Leo', company: 'Other Bound Co', email: '', phone: '', demand: '篡改', source: 'show', parentId: 'show-w131', customerId: 'customer-1', followUpDate: '2026-11-01', estimatedValue: '200', currency: 'USD', ownerId: 'demo-sales' };
      await expect(repo.execute(actor('demo-sales'), workspaceId, {
        requestId: randomUUID(), expectedRevision: 0,
        command: { type: 'market.lead.save', payload: { id: 'lead-w131-unowned-other-cust', input: otherBoundInput } },
      })).rejects.toMatchObject({ status: 404 });
      await expect(repo.execute(actor('demo-sales'), workspaceId, {
        requestId: randomUUID(), expectedRevision: 0,
        command: { type: 'market.lead.save', payload: { id: 'lead-w131-unowned-other-cust', input: { ...otherBoundInput, customerId: '' } } },
      })).rejects.toMatchObject({ status: 404 });
      await expect(repo.execute(actor('demo-sales'), workspaceId, {
        requestId: randomUUID(), expectedRevision: 0,
        command: { type: 'market.showLead.save', payload: { id: 'lead-w131-unowned-other-cust', input: otherBoundInput } },
      })).rejects.toMatchObject({ status: 404 });
      await expect(repo.execute(actor('demo-sales'), workspaceId, {
        requestId: randomUUID(), expectedRevision: 0,
        command: { type: 'market.lead.transition', payload: { id: 'lead-w131-unowned-other-cust', status: 'Lost', note: '越权标流失' } },
      })).rejects.toMatchObject({ status: 404 });
      await expect(repo.execute(actor('demo-sales'), workspaceId, {
        requestId: randomUUID(), expectedRevision: 0,
        command: { type: 'market.showLead.transition', payload: { id: 'lead-w131-unowned-other-cust', status: 'Following', note: '越权跟进' } },
      })).rejects.toMatchObject({ status: 404 });
      await expect(repo.execute(actor('demo-sales'), workspaceId, {
        requestId: randomUUID(), expectedRevision: 0,
        command: { type: 'market.attachment.set', payload: { kind: 'lead', id: 'lead-w131-unowned-other-cust', fileIds: [] } },
      })).rejects.toMatchObject({ status: 404 });
      await expect(repo.execute(actor('demo-sales'), workspaceId, {
        requestId: randomUUID(), expectedRevision: 0,
        command: { type: 'market.attachment.set', payload: { kind: 'showLead', id: 'lead-w131-unowned-other-cust', fileIds: [] } },
      })).rejects.toMatchObject({ status: 404 });
      await expect(repo.execute(actor('demo-sales'), workspaceId, {
        requestId: randomUUID(), expectedRevision: 0,
        command: { type: 'market.lead.convertToCrm', payload: { id: 'lead-w131-unowned-other-cust', customerId: 'customer-0', opportunity: null } },
      })).rejects.toMatchObject({ status: 404 });

      // 2) 转 CRM 同名查重：撞他人客户返回脱敏 409 且绝不回显名称或编码
      let dupOtherErr: any;
      try {
        await repo.execute(actor('demo-sales'), workspaceId, {
          requestId: randomUUID(), expectedRevision: 0,
          command: { type: 'market.lead.convertToCrm', payload: { id: 'lead-w131-dup-other', opportunity: null } },
        });
      } catch (err) {
        dupOtherErr = err;
      }
      expect(dupOtherErr).toMatchObject({ status: 409, code: 'CONFLICT', message: '公司已有同名客户，请联系客户管理或主管核对归属' });
      expect(dupOtherErr.message).not.toContain('Private Secret Apparel');
      expect(dupOtherErr.message).not.toContain('CUS-PRIV-901');

      // 失败请求不得产生任何副作用
      expect({
        leads: db.workspaces.get(workspaceId)!.state.market.leads,
        customers: db.workspaces.get(workspaceId)!.state.customers,
      }).toEqual(snapshotBefore);

      // 3) 转 CRM 同名查重：撞本人可读客户仍保留名称与编码提示
      await expect(repo.execute(actor('demo-sales'), workspaceId, {
        requestId: randomUUID(), expectedRevision: 0,
        command: { type: 'market.lead.convertToCrm', payload: { id: 'lead-w131-dup-own', opportunity: null } },
      })).rejects.toMatchObject({ status: 409, code: 'CONFLICT', message: '已有同名客户 Own Visible Apparel（CUS-OWN-902），请选择该客户' });

      // 4) 真正无主（无客户或绑定本人客户）线索仍可正常跟进、改附件与认领
      await repo.execute(actor('demo-sales'), workspaceId, {
        requestId: randomUUID(), expectedRevision: db.workspaces.get(workspaceId)!.revision,
        command: { type: 'market.showLead.transition', payload: { id: 'lead-w131-unowned-free', status: 'Following', note: '正常跟进自由线索' } },
      });
      await repo.execute(actor('demo-sales'), workspaceId, {
        requestId: randomUUID(), expectedRevision: db.workspaces.get(workspaceId)!.revision,
        command: { type: 'market.showLead.save', payload: { id: 'lead-w131-unowned-free', input: { name: 'Nora', company: 'Free Pool Co', email: 'nora@free.test', phone: '', demand: '报价', source: 'show', parentId: 'show-w131', customerId: '', followUpDate: '2026-11-01', estimatedValue: '400', currency: 'USD', ownerId: 'demo-sales' } } },
      });
      await repo.execute(actor('demo-sales'), workspaceId, {
        requestId: randomUUID(), expectedRevision: db.workspaces.get(workspaceId)!.revision,
        command: { type: 'market.attachment.set', payload: { kind: 'showLead', id: 'lead-w131-unowned-free', fileIds: [] } },
      });
      await repo.execute(actor('demo-sales'), workspaceId, {
        requestId: randomUUID(), expectedRevision: db.workspaces.get(workspaceId)!.revision,
        command: { type: 'market.showLead.transition', payload: { id: 'lead-w131-unowned-own-cust', status: 'Following', note: '本人客户线索可跟进' } },
      });
      expect(db.workspaces.get(workspaceId)!.state.market.leads.find((l: any) => l.id === 'lead-w131-unowned-free')).toMatchObject({ status: 'Following', ownerId: 'demo-sales' });
      expect(db.workspaces.get(workspaceId)!.state.market.leads.find((l: any) => l.id === 'lead-w131-unowned-own-cust').status).toBe('Following');

      // 5) 补强边界：孤立不存在的 customerId 与 ownerId='' 的无主客户一律 fail-closed 404 且无副作用
      const rawAfter = db.workspaces.get(workspaceId)!.state as any;
      rawAfter.customers.push(
        { id: 'cust-w131-empty-owner', code: 'CUS-EMPTY-903', name: 'Empty Owner Co', country: '', city: '', industry: '', ownerId: '', owner: '', grade: '', currency: 'USD', terms: '', incoterm: '', categories: '', creditLimit: 0, since: '2026-10-01' },
        { id: 'cust-w131-multi-priv', code: 'CUS-MULTI-PRIV', name: 'Shared Name Co', country: '', city: '', industry: '', ownerId: 'demo-buyer', owner: 'demo-buyer', grade: '', currency: 'USD', terms: '', incoterm: '', categories: '', creditLimit: 0, since: '2026-10-01' },
        { id: 'cust-w131-multi-own', code: 'CUS-MULTI-OWN', name: 'Shared Name Co', country: '', city: '', industry: '', ownerId: 'demo-sales', owner: 'demo-sales', grade: '', currency: 'USD', terms: '', incoterm: '', categories: '', creditLimit: 0, since: '2026-10-01' },
      );
      rawAfter.market.leads.push(
        { id: 'lead-w131-orphan-cust', name: 'Orphan', company: 'Orphan Bound Co', email: '', phone: '', demand: '色卡', source: 'show', parentId: 'show-w131', customerId: 'cust-w131-missing', followUpDate: '2026-11-01', estimatedValue: '100', actualValue: '0', currency: 'USD', status: 'New', convertedAt: null, ownerId: '   ', owner: '', note: '', fileIds: [], createdAt: '2026-10-13T00:00:00.000Z', updatedAt: '2026-10-13T00:00:00.000Z' },
        { id: 'lead-w131-empty-owner-cust', name: 'UnownedCust', company: 'Empty Owner Bound Co', email: '', phone: '', demand: '色卡', source: 'show', parentId: 'show-w131', customerId: 'cust-w131-empty-owner', followUpDate: '2026-11-01', estimatedValue: '100', actualValue: '0', currency: 'USD', status: 'New', convertedAt: null, ownerId: '', owner: '', note: '', fileIds: [], createdAt: '2026-10-13T00:00:00.000Z', updatedAt: '2026-10-13T00:00:00.000Z' },
        { id: 'lead-w131-multi-dup', name: 'Multi', company: 'shared name co', email: 'multi@dup.test', phone: '', demand: '大货', source: 'show', parentId: 'show-w131', customerId: '', followUpDate: '2026-11-01', estimatedValue: '500', actualValue: '0', currency: 'USD', status: 'New', convertedAt: null, ownerId: 'demo-sales', owner: 'demo-sales', note: '', fileIds: [], createdAt: '2026-10-13T00:00:00.000Z', updatedAt: '2026-10-13T00:00:00.000Z' },
      );
      const revNow = db.workspaces.get(workspaceId)!.revision;
      const snap5 = structuredClone({
        leads: db.workspaces.get(workspaceId)!.state.market.leads,
        customers: db.workspaces.get(workspaceId)!.state.customers,
      });
      await expect(repo.execute(actor('demo-sales'), workspaceId, {
        requestId: randomUUID(), expectedRevision: revNow,
        command: { type: 'market.lead.transition', payload: { id: 'lead-w131-orphan-cust', status: 'Lost', note: '孤立客户线索不得修改' } },
      })).rejects.toMatchObject({ status: 404 });
      await expect(repo.execute(actor('demo-sales'), workspaceId, {
        requestId: randomUUID(), expectedRevision: revNow,
        command: { type: 'market.showLead.transition', payload: { id: 'lead-w131-empty-owner-cust', status: 'Lost', note: '无主客户线索不得修改' } },
      })).rejects.toMatchObject({ status: 404 });

      // 6) repo.preview 撞他人同名客户同样返回脱敏 409 且不回显名称或编码
      let previewDupErr: any;
      try {
        await repo.preview(actor('demo-sales'), workspaceId, {
          requestId: randomUUID(), expectedRevision: revNow,
          command: { type: 'market.lead.convertToCrm', payload: { id: 'lead-w131-dup-other', opportunity: null } },
        });
      } catch (err) {
        previewDupErr = err;
      }
      expect(previewDupErr).toMatchObject({ status: 409, code: 'CONFLICT', message: '公司已有同名客户，请联系客户管理或主管核对归属' });
      expect(previewDupErr.message).not.toContain('Private Secret Apparel');
      expect(previewDupErr.message).not.toContain('CUS-PRIV-901');

      // 7) 多条历史同名客户（他人 + 本人）优先回显本人可读客户
      let multiDupErr: any;
      try {
        await repo.execute(actor('demo-sales'), workspaceId, {
          requestId: randomUUID(), expectedRevision: revNow,
          command: { type: 'market.lead.convertToCrm', payload: { id: 'lead-w131-multi-dup', opportunity: null } },
        });
      } catch (err) {
        multiDupErr = err;
      }
      expect(multiDupErr).toMatchObject({ status: 409, code: 'CONFLICT', message: '已有同名客户 Shared Name Co（CUS-MULTI-OWN），请选择该客户' });
      expect(multiDupErr.message).not.toContain('CUS-MULTI-PRIV');

      // 8) 无 relations:read 权限调用 convertToCrm 撞同名客户（即使本人名下）也返回脱敏 409
      auth.users.get('demo-sales')!.permissions = ['marketing:write', 'seasons:write', 'relations:write'];
      let noReadDupErr: any;
      try {
        await repo.execute(actor('demo-sales'), workspaceId, {
          requestId: randomUUID(), expectedRevision: revNow,
          command: { type: 'market.lead.convertToCrm', payload: { id: 'lead-w131-dup-own', opportunity: null } },
        });
      } catch (err) {
        noReadDupErr = err;
      }
      expect(noReadDupErr).toMatchObject({ status: 409, code: 'CONFLICT', message: '公司已有同名客户，请联系客户管理或主管核对归属' });
      expect(noReadDupErr.message).not.toContain('Own Visible Apparel');
      expect(noReadDupErr.message).not.toContain('CUS-OWN-902');

      expect({
        leads: db.workspaces.get(workspaceId)!.state.market.leads,
        customers: db.workspaces.get(workspaceId)!.state.customers,
      }).toEqual(snap5);
    } finally {
      auth.users.get('demo-sales')!.permissions = prevGrants;
    }
  });
});

describe('Wave 27 Track 1: platform.fabricCostSnapshots 跨团队读隔离与越权引用拦截', () => {
  it('blocks cross-team sales reps from reading or linking another team fabricCostSnapshot while allowing own and linked snapshots', async () => {
    const raw = db.workspaces.get(workspaceId)!.state as any;
    raw.platform.fabricCostSnapshots = [
      { id: 'snap-sales-own', code: 'FC-2026-A1', standardId: 'std-1', standardName: 'A厂标准', standardVersion: 1, fabricName: 'A组全棉斜纹', input: {}, result: { finalExFactoryPriceCny: 42 }, createdAt: '2026-10-13T01:00:00Z', createdBy: 'demo-sales', createdById: 'demo-sales' },
      { id: 'snap-buyer-priv', code: 'FC-2026-B1', standardId: 'std-2', standardName: 'B厂机密标准', standardVersion: 1, fabricName: 'B组特供秘方布', input: {}, result: { finalExFactoryPriceCny: 99 }, createdAt: '2026-10-13T01:00:00Z', createdBy: 'demo-buyer', createdById: 'demo-buyer' },
      { id: 'snap-buyer-linked', code: 'FC-2026-B2', standardId: 'std-2', standardName: 'B厂标准', standardVersion: 1, fabricName: '已关联可见试算面料', input: {}, result: { finalExFactoryPriceCny: 55 }, createdAt: '2026-10-13T01:00:00Z', createdBy: 'demo-buyer', createdById: 'demo-buyer' },
    ];
    raw.events.unshift(
      { id: 'ev-fc-own', entityType: 'pricing', entityId: 'snap-sales-own', actor: 'demo-sales', at: '2026-10-13T01:00:00Z', text: '保存面料工艺核价 FC-2026-A1', fileIds: [] },
      { id: 'ev-fc-priv', entityType: 'pricing', entityId: 'snap-buyer-priv', actor: 'demo-buyer', at: '2026-10-13T01:00:00Z', text: '保存面料工艺核价 FC-2026-B1 B组特供秘方布', fileIds: [] },
    );
    const salesOrder = raw.orders.find((o: any) => o.customerId === 'customer-0' && o.governance?.status === 'approved') || raw.orders.find((o: any) => o.customerId === 'customer-0');
    expect(salesOrder).toBeTruthy();
    if (salesOrder.governance) salesOrder.governance.status = 'approved';
    raw.platform.pricing.push({
      id: 'pricing-linked-sales',
      orderId: salesOrder.id,
      purchaseCostCny: 55,
      refundRate: 13,
      exchangeRate: 7.2,
      profitMargin: 20,
      commissionRate: 0,
      basis: '关联可见快照',
      netUsdCost: 6.75,
      profitAmount: 1.35,
      commissionAmount: 0,
      finalUnitPrice: 8.1,
      createdAt: '2026-10-13T02:00:00Z',
      fabricCostSnapshotId: 'snap-buyer-linked',
    });

    const salesGrants = auth.users.get('demo-sales')!.permissions;
    const prevGrants = [...salesGrants];
    try {
      for (const scope of ['pricing:read', 'pricing:write']) {
        if (!salesGrants.includes(scope)) salesGrants.push(scope);
      }

      // 1) demo-sales 读取工作区：仅看到本人快照 + 自身可见定价试算关联的快照，绝不看到 B 组私密快照及其事件
      const salesView = (await repo.get(actor('demo-sales'), workspaceId)).state;
      expect(salesView.platform.fabricCostSnapshots?.map(s => s.id)).toEqual(['snap-sales-own', 'snap-buyer-linked']);
      expect(JSON.stringify(salesView)).not.toContain('B组特供秘方布');
      expect(salesView.events.some(e => e.id === 'ev-fc-priv')).toBe(false);
      expect(salesView.events.some(e => e.id === 'ev-fc-own')).toBe(true);

      // 2) demo-sales 试图在 platform.pricing.save 中越权引用 B 组私密快照 ID -> 404 拒绝且状态未变更
      const before = structuredClone(db.workspaces.get(workspaceId)!.state);
      await expect(repo.execute(actor('demo-sales'), workspaceId, {
        requestId: randomUUID(),
        expectedRevision: db.workspaces.get(workspaceId)!.revision,
        command: {
          type: 'platform.pricing.save',
          payload: {
            orderId: salesOrder.id,
            purchaseCostCny: 99,
            refundRate: 13,
            exchangeRate: 7.2,
            profitMargin: 25,
            commissionRate: 5,
            basis: '越权引用测试',
            fabricCostSnapshotId: 'snap-buyer-priv',
          },
        },
      })).rejects.toMatchObject({ status: 404 });
      expect(db.workspaces.get(workspaceId)!.state).toEqual(before);

      // 3) demo-sales 引用本人快照创建定价试算 -> 放行
      const ok = await repo.execute(actor('demo-sales'), workspaceId, {
        requestId: randomUUID(),
        expectedRevision: db.workspaces.get(workspaceId)!.revision,
        command: {
          type: 'platform.pricing.save',
          payload: {
            orderId: salesOrder.id,
            purchaseCostCny: 42,
            refundRate: 13,
            exchangeRate: 7.2,
            profitMargin: 25,
            commissionRate: 5,
            basis: '本人快照引用',
            fabricCostSnapshotId: 'snap-sales-own',
          },
        },
      });
      // 持久化落库已绑定本人快照；无 sensitive:profit 的投影视图按 AX2-02 剥离 fabricCostSnapshotId 防闭式联立反推毛利率
      expect(db.workspaces.get(workspaceId)!.state.platform.pricing.find(p => p.id === ok.receipt.result.id)?.fabricCostSnapshotId).toBe('snap-sales-own');
      expect(ok.workspace.state.platform.pricing.find(p => p.id === ok.receipt.result.id)?.fabricCostSnapshotId).toBeUndefined();
    } finally {
      auth.users.get('demo-sales')!.permissions = prevGrants;
    }
  });
});
