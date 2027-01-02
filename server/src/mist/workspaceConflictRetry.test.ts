import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import * as contract from '../shared/mistWorkspace';
import { MIST_READ_SECTIONS } from './access';
import { MistPrivateFiles } from './files';
import { MistLocalDatabase } from './local';
import { MIST_MAX_REBASE_GAP, MIST_MAX_SAVE_ATTEMPTS, MistRepository, mistChangeKeys, type MistContract } from './repository';
import { MemoryMistDatabase, requestReceiptCount, testActor, testAuthority, testContract } from './__tests__/support';
import { AGENT_AUDIT_FIELD } from './agentAudit';
import {fixture as shipmentFixture} from './__tests__/professionalFulfillment';

/** 业务门禁与需重新确认的命令：只用于本回归，验证自动合并在最新状态上重新执行规则。 */
const gatedContract: MistContract = {
  ...testContract,
  applyMistCommand: (state: any, command: any, context: any) => {
    // A real low-risk command name reaches the audit/retry path; this fixture only models notes.
    if (command.type === 'calendar.save') command = { ...command, type: 'notes.add' };
    if (command.type === 'settings.lock') { state.settings.locked = true; return { state, result: {} }; }
    if (command.type === 'notes.confirm') { Object.assign(state.notes.find((note: any) => note.id === command.payload.id), { confirmed: true, confirmedBy: context.actorId }); return { state, result: {} }; }
    if (command.type === 'notes.add' && state.settings.locked) throw Object.assign(new Error('空间已锁定，不能新增'), { code: 'LOCKED', status: 409 });
    return testContract.applyMistCommand(state, command, context);
  },
};
/** 让前若干次事务在提交前失败（模拟 PostgreSQL 可串行化冲突 P2034）；可选在失败前让他人先提交。 */
class FlakyDatabase extends MemoryMistDatabase {
  failures = 0; attempts = 0; beforeFailure?: () => Promise<void>;
  /** 默认 P2034；行锁原生查询（FOR UPDATE）遇到可串行化失败时 Prisma 报 P2010 + SQLSTATE 40001。 */
  failure: () => Error = () => Object.assign(new Error('could not serialize access due to concurrent update'), { code: 'P2034' });
  async $transaction<T>(run: (tx: any) => Promise<T>) {
    let wrote = false;
    try {
      return await super.$transaction(async tx => {
        this.attempts++;
        const update = tx.mistWorkspace.update; tx.mistWorkspace.update = (args: any) => { wrote = true; return update(args); };
        const result = await run(tx);
        if (wrote && this.failures > 0) { this.failures--; throw this.failure(); }
        return result;
      });
    } catch (error) { const competitor = this.beforeFailure; this.beforeFailure = undefined; if (competitor) await competitor(); throw error; }
  }
}
let root: string, db: MemoryMistDatabase, auth: ReturnType<typeof testAuthority>, files: MistPrivateFiles;
const owner = testActor('owner'), other = testActor('other');
const repoFor = (database: any, rules: MistContract = gatedContract) => new MistRepository(database, rules, files, auth.authorize);
const note = (requestId: string, expectedRevision: number, text = requestId) => ({ requestId, expectedRevision, command: { type: 'notes.add', payload: { text } } });
const agentNote = (...args: Parameters<typeof note>) => { const input = note(...args); return { ...input, command: { ...input.command, type: 'calendar.save' } }; };
const money = (requestId: string, expectedRevision: number, cents: number) => ({ requestId, expectedRevision, command: { type: 'money.add', payload: { cents } } });
async function sharedWorkspace(repo: MistRepository, database: MemoryMistDatabase = db) {
  const workspace = await repo.create(owner, { name: '并发保存', seed: 'empty' });
  database.workspaces.get(workspace.id).state.memberIds = ['other'];
  return workspace.id;
}
const stored = async (id: string) => readdir(path.join(root, id)).catch(() => [] as string[]);
beforeEach(async () => { root = await mkdtemp(path.join(tmpdir(), 'mist-conflict-retry-')); db = new MemoryMistDatabase(); auth = testAuthority(); files = new MistPrivateFiles(root); });
afterEach(async () => { await rm(root, { recursive: true, force: true }); });

describe('多人保存冲突自动重试：只在最新状态上重新执行可证明互不覆盖的命令', () => {
  it.each([true,false])('checks a QC report physical source without refusing unrelated merging (related %s)',async related=>{
    const all=[...new Set(MIST_READ_SECTIONS.flatMap(section=>section.permissions)),'orders:write','products:write','relations:write','qc:garment_chain:write'];auth.users.get('owner')!.permissions=all;auth.users.get('other')!.permissions=all;
    const repo=repoFor(db,contract),created=await repo.create(owner,{name:'QC source',seed:'empty'}),f=shipmentFixture(),branch=f.released();
    const source={kind:'orderLine' as const,orderId:f.orderId,lineId:f.state.orderLines[0].id,productionId:branch.productionId};
    const sampleId=f.run({type:'fulfillment.samples.create',payload:{name:'复核产前样',category:'成衣',form:'产前样',quantity:1,unit:'件',size:'M',color:'蓝',location:'样品室',source,role:'pp',fileIds:[],note:'独立物理样品'}}).id!;
    const taskId=f.run({type:'fulfillment.qc.request',payload:{source,sampleId,domain:'garment',kind:'sample',factory:'工厂',location:'样品室',contact:'',due:'2026-10-13'}}).id!;
    f.run({type:'fulfillment.qc.claim',payload:{id:taskId,domain:'garment'}},{...f.context,actorId:'owner',actorName:'QC'});
    const state=structuredClone(f.state);state.memberIds=['other'];state.settings.businessClock={mode:'fixed',at:f.context.now,timezone:'Asia/Shanghai'};db.workspaces.get(created.id).state=state;
    const change=related?{type:'fulfillment.samples.edit',payload:{...state.fulfillment.samples.find(sample=>sample.id===sampleId),id:sampleId,color:'红'}}:{type:'contact.save',payload:{customerId:state.customers[0].id,name:'新联系人',role:'收货',email:'',phone:''}};
    await repo.execute(other,created.id,{requestId:'concurrent-qc-source',expectedRevision:0,command:change}as any);
    if(related)expect(db.workspaces.get(created.id).state.fulfillment.samples.find((sample:any)=>sample.id===sampleId).qualityRevision).toBe(2);
    const command={type:'fulfillment.qc.report',payload:{id:taskId,domain:'garment',result:'pass',report:'QC-OLD-PHYSICAL',opinion:'原蓝色样品测量',measurements:[{point:'胸围',standard:100,actual:100.2,tolerance:1}],fileIds:[],reviewedAt:f.context.now}}as any;
    const before=structuredClone(db.workspaces.get(created.id)),receipts=requestReceiptCount(db);
    if(!related){const merged=await repo.execute(owner,created.id,{requestId:'old-qc-report',expectedRevision:0,command});expect(merged.receipt.revision).toBe(2);return;}
    await expect(repo.execute(owner,created.id,{requestId:'old-qc-report',expectedRevision:0,command})).rejects.toMatchObject({code:'REVISION_CONFLICT',status:409});
    expect(db.workspaces.get(created.id)).toEqual(before);expect(requestReceiptCount(db)).toBe(receipts);
    const fresh=await repo.execute(owner,created.id,{requestId:'checked-qc-report',expectedRevision:1,command:{...command,payload:{...command.payload,report:'QC-CURRENT-PHYSICAL',opinion:'重新核对当前红色实物'}}});
    expect(fresh.workspace.state.fulfillment.qcReports.find((report:any)=>report.report==='QC-CURRENT-PHYSICAL').scopeRevision).toBe(2);
  });
  it.each([['save',true],['save',false],['sourceTerms',true],['sourceTerms',false]] as const)('checks shipment %s read sources while preserving unrelated merging (related %s)',async(kind,related)=>{
    const all=[...new Set(MIST_READ_SECTIONS.flatMap(section=>section.permissions)),'orders:write','shipments:write','relations:write','products:write'];auth.users.get('owner')!.permissions=all;auth.users.get('other')!.permissions=all;
    const repo=repoFor(db,contract),created=await repo.create(owner,{name:'Shipment source',seed:'empty'}),f=shipmentFixture();let command:any;
    if(kind==='save'){
      const branch=f.released();f.receiveAndComplete(branch.productionId,branch.purchaseId);const id=f.shipment(branch.productionId),s=f.state.fulfillment.shipments.find(row=>row.id===id)!;
      command={type:'fulfillment.shipments.save',payload:{...s,note:'已核对本次出运要求'}};
    }else{
      f.approveOrder();command={type:'fulfillment.shipments.sourceTerms',payload:{orderId:f.orderId,consignee:'客户收货仓',partialAllowed:true,mode:'sea',confirmedAt:'2026-10-13',evidence:'已签合同'}};
    }
    const state=structuredClone(f.state);state.memberIds=['other'];db.workspaces.get(created.id).state=state;
    const change=related?(kind==='save'?{type:'production.update',payload:{id:state.productions[0].id,pct:state.productions[0].pct,risk:'待复核出运安排'}}:{type:'order.checklist',payload:{orderId:f.orderId,itemId:state.orders[0].checklist[0].id,done:true}}):{type:'contact.save',payload:{customerId:state.customers[0].id,name:'新联系人',role:'收货',email:'',phone:''}};
    await repo.execute(other,created.id,{requestId:'concurrent-change',expectedRevision:0,command:change}as any);
    const before=structuredClone(db.workspaces.get(created.id)),receipts=requestReceiptCount(db);
    if(!related){const merged=await repo.execute(owner,created.id,{requestId:'old-shipment',expectedRevision:0,command});expect(merged.receipt.revision).toBe(2);return;}
    await expect(repo.execute(owner,created.id,{requestId:'old-shipment',expectedRevision:0,command})).rejects.toMatchObject({code:'REVISION_CONFLICT',status:409});
    expect(db.workspaces.get(created.id)).toEqual(before);expect(requestReceiptCount(db)).toBe(receipts);
    const fresh=await repo.execute(owner,created.id,{requestId:'checked-shipment',expectedRevision:1,command});expect(fresh.receipt.revision).toBe(2);
  });
  it('Agent事务重试仅保留最后一次实际提交的审计，公开回执不携带内部差异', async () => {
    const database = new FlakyDatabase(), repo = repoFor(database), id = await sharedWorkspace(repo, database);
    database.failures = 2;
    const result = await repo.execute({ ...owner, actorKind: 'agent', agentMode: 'operate', agentSessionId: 'retry-session' } as any, id, agentNote('agent-retry', 0));
    const saved = [...database.receipts.values()].filter(row => row.result[AGENT_AUDIT_FIELD]);
    expect(saved).toHaveLength(1);
    expect(database.workspaces.get(id).state.notes).toHaveLength(1);
    expect(saved[0].result[AGENT_AUDIT_FIELD]).toMatchObject({ agentSessionId: 'retry-session', baseRevision: 0, committedRevision: 1 });
    expect(saved[0].result[AGENT_AUDIT_FIELD].changes).toContainEqual({ path: ['k:notes', 'i:' + result.receipt.result.id], operation: 'add', after: { id: result.receipt.result.id, text: 'agent-retry' }, afterIndex: 0 });
    expect(JSON.stringify(result)).not.toContain(AGENT_AUDIT_FIELD);
  });

  it('另一会话抢先提交同编号时回放原回执，只保留实际提交会话的审计且不泄漏', async () => {
    const database = new FlakyDatabase(), repo = repoFor(database), id = await sharedWorkspace(repo, database);
    const actor = { ...owner, actorKind: 'agent', agentMode: 'operate', agentSessionId: 'first-session' } as any;
    database.failures = 1;
    // Separate client/connection pool: a competitor must not wait on this request's in-process write queue.
    const competitor = repoFor(new Proxy(database, {}));
    database.beforeFailure = async () => { await competitor.execute({ ...actor, agentSessionId: 'committed-session' }, id, agentNote('same-operation', 0)); };
    const result = await repo.execute(actor, id, agentNote('same-operation', 0));
    expect(result.replayed).toBe(true);
    const saved = [...database.receipts.values()].filter(row => row.result[AGENT_AUDIT_FIELD]);
    expect(saved).toHaveLength(1);
    expect(saved[0].result[AGENT_AUDIT_FIELD].agentSessionId).toBe('committed-session');
    expect(database.workspaces.get(id).state.notes).toHaveLength(1);
    expect(JSON.stringify(result)).not.toContain(AGENT_AUDIT_FIELD);
  });

  it('两人基于同一版本各自新增记录，两条都保留，回执保持各自原始请求', async () => {
    const repo = repoFor(db), id = await sharedWorkspace(repo);
    const first = await repo.execute(owner, id, note('owner-note', 0, '甲'));
    const second = await repo.execute(other, id, note('other-note', 0, '乙'));
    expect(first.receipt.revision).toBe(1); expect(second.receipt.revision).toBe(2); expect(second.replayed).toBe(false);
    expect(second.receipt).toMatchObject({expectedRevision:0,revision:2});
    expect(await repo.receipt(other,id,'other-note')).toEqual(second.receipt);
    expect(db.workspaces.get(id).state.notes.map((item: any) => item.text)).toEqual(['甲', '乙']);
    expect(db.receipts.get(`${id}:other-note`)).toMatchObject({ actorId: 'other', expectedRevision: 0, result: { revision: 2 } });
    expect(requestReceiptCount(db)).toBe(3); // 含创建空间回执
  });

  it('真实业务规则：两人同时给不同客户保存联系人，两条联系人和两条动态都保留', async () => {
    const all = [...new Set(MIST_READ_SECTIONS.flatMap(section => section.permissions)), 'relations:write'];
    auth.users.get('owner')!.permissions = all; auth.users.get('other')!.permissions = all;
    const repo = repoFor(db, contract), workspace = await repo.create(owner, { name: '真实规则', seed: 'demo' });
    db.workspaces.get(workspace.id).state.memberIds = ['other'];
    const customers = db.workspaces.get(workspace.id).state.customers.map((item: any) => item.id), base = workspace.revision, events = db.workspaces.get(workspace.id).state.events.length;
    const save = (requestId: string, customerId: string, name: string, payloadId?: string) => ({ requestId, expectedRevision: base, command: { type: 'contact.save', payload: { ...(payloadId ? { id: payloadId } : {}), customerId, name, role: '', email: '', phone: '' } } as any });
    const first = await repo.execute(owner, workspace.id, save('a', customers[0], '甲方联系人'));
    await repo.execute(other, workspace.id, save('b', customers[1], '乙方联系人'));
    const state = db.workspaces.get(workspace.id).state;
    expect(state.contacts.map((item: any) => item.name)).toEqual(expect.arrayContaining(['甲方联系人', '乙方联系人']));
    expect(state.events).toHaveLength(events + 2);
    // 同一联系人被两人基于旧版本改写：后到者被拒，不吞掉先到者的修改。
    const contactId = first.receipt.result.id, now = db.workspaces.get(workspace.id).revision;
    await repo.execute(owner, workspace.id, { ...save('c', customers[0], '甲改名', contactId), expectedRevision: now });
    await expect(repo.execute(other, workspace.id, { ...save('d', customers[0], '乙改名', contactId), expectedRevision: now })).rejects.toMatchObject({ code: 'REVISION_CONFLICT', status: 409 });
    expect(db.workspaces.get(workspace.id).state.contacts.find((item: any) => item.id === contactId).name).toBe('甲改名');
  });

  it('同一请求重放只执行一次并返回原回执；同编号不同内容、伪造版本标记编号均被拒绝', async () => {
    const repo = repoFor(db), id = await sharedWorkspace(repo);
    await repo.execute(owner, id, note('owner-note', 0));
    const original = await repo.execute(other, id, note('retry-me', 0, '乙'));
    await repo.execute(owner, id, note('owner-later', 2));
    const replay = await repo.execute(other, id, note('retry-me', 0, '乙'));
    expect(replay).toMatchObject({ replayed: true, receipt: original.receipt });
    expect(db.workspaces.get(id).state.notes.filter((item: any) => item.text === '乙')).toHaveLength(1);
    await expect(repo.execute(other, id, note('retry-me', 0, '丙'))).rejects.toMatchObject({ code: 'REQUEST_CONFLICT', status: 409 });
    await expect(repo.execute(other, id, note('retry-me', 1, '乙'))).rejects.toMatchObject({ code: 'REQUEST_CONFLICT', status: 409 });
    await expect(repo.execute(other, id, note('mist-revision:9', 3))).rejects.toMatchObject({ code: 'INVALID_INPUT', status: 400 });
    await expect(repo.receipt(owner, id, 'mist-revision:1')).rejects.toMatchObject({ code: 'INVALID_INPUT' });
    expect(requestReceiptCount(db)).toBe(4); expect(db.workspaces.get(id).revision).toBe(3);
  });

  it('同一字段的覆盖式修改不自动合并，明确冲突且保留对方的更新', async () => {
    const repo = repoFor(db), id = await sharedWorkspace(repo);
    await repo.execute(owner, id, money('first', 0, 5));
    await expect(repo.execute(owner, id, money('second', 0, 7))).rejects.toMatchObject({ code: 'REVISION_CONFLICT', status: 409, message: expect.stringContaining('同一记录') });
    expect(db.workspaces.get(id)).toMatchObject({ revision: 1, state: { money: { cents: 5 } } });
    expect(db.receipts.has(`${id}:second`)).toBe(false);
  });

  it('重试时重新核验账号、成员与权限：被撤销后不再写入', async () => {
    const repo = repoFor(db), id = await sharedWorkspace(repo);
    await repo.execute(owner, id, note('owner-note', 0));
    auth.users.get('other')!.permissions = [];
    await expect(repo.execute(other, id, note('denied', 0))).rejects.toMatchObject({ code: 'FORBIDDEN', status: 403 });
    auth.users.get('other')!.permissions = ['products:write']; db.workspaces.get(id).state.memberIds = [];
    await expect(repo.execute(other, id, note('removed', 0))).rejects.toMatchObject({ code: 'NOT_FOUND', status: 404 });
    db.workspaces.get(id).state.memberIds = ['other']; auth.users.get('other')!.active = false;
    await expect(repo.execute(other, id, note('disabled', 0))).rejects.toMatchObject({ code: 'ACCOUNT_DISABLED', status: 401 });
    expect(db.workspaces.get(id).revision).toBe(1); expect(requestReceiptCount(db)).toBe(2);
  });

  it('业务条件被他人改变时按最新状态重新判断并拒绝；确认类命令只在所办理记录未被改动时合并；正式单据不自动合并', async () => {
    const repo = repoFor(db), id = await sharedWorkspace(repo);
    const added = await repo.execute(owner, id, note('seed', 0));
    await repo.execute(owner, id, { requestId: 'lock', expectedRevision: 1, command: { type: 'settings.lock', payload: {} } });
    await expect(repo.execute(other, id, note('late', 1))).rejects.toMatchObject({ code: 'LOCKED' });
    // 期间他人只改了别的位置（空间设置）：确认这条记录在最新状态上执行。
    await expect(repo.execute(owner, id, { requestId: 'confirm', expectedRevision: 1, command: { type: 'notes.confirm', payload: { id: added.receipt.result.id } } })).resolves.toMatchObject({ replayed: false, receipt: { revision: 3 } });
    expect(db.workspaces.get(id).state.notes[0].confirmed).toBe(true);
    // 同一记录已被他人改过：基于旧版本的确认被拒，要求刷新核对。
    await expect(repo.execute(other, id, { requestId: 'confirm-again', expectedRevision: 2, command: { type: 'notes.confirm', payload: { id: added.receipt.result.id } } })).rejects.toMatchObject({ code: 'REVISION_CONFLICT', message: expect.stringContaining('同一记录') });
    await expect(repo.execute(owner, id, { requestId: 'notice', expectedRevision: 1, command: { type: 'development.notice.generate', payload: {} } } as any)).rejects.toMatchObject({ code: 'REVISION_CONFLICT', message: expect.stringContaining('重新确认') });
    await expect(repo.execute(owner, id, { requestId: 'doc', expectedRevision: 1, command: { type: 'market.quotation.document', payload: {} } } as any)).rejects.toMatchObject({ code: 'REVISION_CONFLICT', message: expect.stringContaining('重新确认') });
    expect(db.workspaces.get(id).revision).toBe(3);
  });

  it('无法证明安全的落后版本照旧拒绝：缺少写入记录（成员变更）或落后过多', async () => {
    const repo = repoFor(db), id = await sharedWorkspace(repo);
    db.workspaces.get(id).revision = 1; // 模拟一个未记录写入位置的旧版本（例如成员授权、审批决定）
    await expect(repo.execute(owner, id, note('unknown', 0))).rejects.toMatchObject({ code: 'REVISION_CONFLICT', message: expect.stringContaining('无法确认') });
    for (let value = 1; value <= MIST_MAX_REBASE_GAP + 1; value++) await repo.execute(owner, id, note('n' + value, value));
    await expect(repo.execute(other, id, note('too-far', 1))).rejects.toMatchObject({ code: 'REVISION_CONFLICT', message: expect.stringContaining('较多更新') });
    await expect(repo.execute(other, id, note('near', 2))).resolves.toMatchObject({ replayed: false });
  });

  it('可串行化冲突时用新事务重试：对方先提交的安全修改与本次修改都保留', async () => {
    const flaky = new FlakyDatabase(), repo = repoFor(flaky), id = await sharedWorkspace(repo, flaky);
    flaky.failures = 1; flaky.attempts = 0;
    // 竞争者是另一个服务进程（另一个连接池）：不走本进程的写入队列，直接在库里抢先提交。
    const competitor = repoFor(new Proxy(flaky, {}));
    flaky.beforeFailure = async () => { await competitor.execute(other, id, note('competitor', 0, '乙')); };
    const result = await repo.execute(owner, id, note('mine', 0, '甲'));
    expect(result).toMatchObject({ replayed: false, receipt: { revision: 2 } });
    expect(flaky.workspaces.get(id).state.notes.map((item: any) => item.text)).toEqual(['乙', '甲']);
    expect(requestReceiptCount(flaky)).toBe(3);
    flaky.failures = 1; flaky.failure = () => Object.assign(new Error('Raw query failed'), { code: 'P2010', meta: { code: '40001' } });
    await expect(repo.execute(owner, id, note('raw-lock', 2))).resolves.toMatchObject({ replayed: false, receipt: { revision: 3 } });
    flaky.failures = 1; flaky.failure = () => Object.assign(new Error('Raw query failed'), { code: 'P2010', meta: { code: '23505' } });
    await expect(repo.execute(owner, id, note('not-retried', 3))).rejects.toMatchObject({ code: 'P2010' });
    expect(flaky.workspaces.get(id).revision).toBe(3);
  });

  it('重试有上限：持续冲突时给出明确错误，不留下回执或文件', async () => {
    const flaky = new FlakyDatabase(), repo = repoFor(flaky), id = await sharedWorkspace(repo, flaky);
    flaky.failures = 100; flaky.attempts = 0;
    await expect(repo.execute(owner, id, note('busy', 0))).rejects.toMatchObject({ code: 'REVISION_CONFLICT', status: 409, message: expect.stringContaining(`重试${MIST_MAX_SAVE_ATTEMPTS}次`) });
    const executeAttempts = flaky.attempts;
    flaky.attempts = 0;
    await expect(repo.upload(owner, id, { requestId: 'busy-file', expectedRevision: 0 }, { name: 'a.txt', mimeType: 'text/plain', bytes: Buffer.from('a') })).rejects.toMatchObject({ code: 'REVISION_CONFLICT' });
    // 每次尝试 = 1 笔写事务 + 1 笔回执核对事务。
    expect(executeAttempts).toBe(MIST_MAX_SAVE_ATTEMPTS * 2); expect(flaky.attempts).toBe(MIST_MAX_SAVE_ATTEMPTS * 2);
    expect(flaky.workspaces.get(id).revision).toBe(0); expect(requestReceiptCount(flaky)).toBe(1); expect(flaky.receipts.size).toBe(1); expect(await stored(id)).toEqual([]);
  });

  it('附件上传落后版本时合并一次，失败或重放不重复生成文件', async () => {
    const repo = repoFor(db), id = await sharedWorkspace(repo);
    await repo.execute(other, id, note('other-note', 0));
    const file = { name: 'a.txt', mimeType: 'text/plain', bytes: Buffer.from('hello') };
    const uploaded = await repo.upload(owner, id, { requestId: 'file', expectedRevision: 0 }, file);
    const replay = await repo.upload(owner, id, { requestId: 'file', expectedRevision: 0 }, file);
    expect(replay).toMatchObject({ replayed: true, receipt: uploaded.receipt });
    expect(db.workspaces.get(id).state.files).toHaveLength(1); expect(await stored(id)).toHaveLength(1);
    db.workspaces.get(id).revision = 9; // 无写入记录的版本：拒绝且删除本次已写入的文件
    await expect(repo.upload(owner, id, { requestId: 'file-2', expectedRevision: 2 }, file)).rejects.toMatchObject({ code: 'REVISION_CONFLICT' });
    expect(await stored(id)).toHaveLength(1); expect(requestReceiptCount(db)).toBe(3);
  });

  it('相同上传请求竞争时清理回滚尝试的文件，只保留成功回执引用的一个文件', async () => {
    const flaky = new FlakyDatabase(), repo = repoFor(flaky), id = await sharedWorkspace(repo, flaky);
    const input = { requestId: 'same-upload', expectedRevision: 0 };
    const file = { name: 'same.txt', mimeType: 'text/plain', bytes: Buffer.from('same content') };
    let winner: Awaited<ReturnType<MistRepository['upload']>> | undefined;
    flaky.failures = 1;
    // 同一个请求属于同一个身份；竞争者使用同一账号模拟另一个连接。
    const competitor = repoFor(new Proxy(flaky, {}));
    flaky.beforeFailure = async () => { winner = await competitor.upload(owner, id, input, file); };
    const replay = await repo.upload(owner, id, input, file);
    expect(replay).toMatchObject({ replayed: true, receipt: winner!.receipt });
    expect(flaky.workspaces.get(id).state.files).toHaveLength(1);
    expect(await stored(id)).toEqual([winner!.receipt.result.id]);
    expect(requestReceiptCount(flaky)).toBe(2);
  });

  it('本地运行时使用同一套合并与重放规则，并在重启后保留', async () => {
    const local = new MistLocalDatabase(path.join(root, 'local-store')); await local.ready;
    const repo = repoFor(local), workspace = await repo.create(owner, { name: '本地并发', seed: 'empty' });
    await repo.execute(owner, workspace.id, note('a', 0, '甲'));
    const merged = await repo.execute(owner, workspace.id, note('b', 0, '乙'));
    await expect(repo.execute(owner, workspace.id, money('m1', 2, 1)).then(() => repo.execute(owner, workspace.id, money('m2', 2, 1)))).rejects.toMatchObject({ code: 'REVISION_CONFLICT' });
    const restarted = repoFor(new MistLocalDatabase(path.join(root, 'local-store')));
    expect((await restarted.get(owner, workspace.id)).state.notes.map((item: any) => item.text)).toEqual(['甲', '乙']);
    expect(await restarted.execute(owner, workspace.id, note('b', 0, '乙'))).toMatchObject({ replayed: true, receipt: merged.receipt });
  });

  it('写入位置按记录比较：同一数组里不同记录互不冲突，同一记录或无编号数组整体冲突', () => {
    expect(mistChangeKeys({ list: [{ id: 'a', v: 1 }] }, { list: [{ id: 'a', v: 1 }, { id: 'b', v: 2 }] })).toEqual([['k:list', 'i:b']]);
    expect(mistChangeKeys({ list: [{ id: 'a', v: 1 }] }, { list: [{ id: 'a', v: 2 }] })).toEqual([['k:list', 'i:a']]);
    expect(mistChangeKeys({ tags: ['x'] }, { tags: ['x', 'y'] })).toEqual([['k:tags']]);
    expect(mistChangeKeys({ reviewerIds: ['a'], s: { n: 1 } }, { reviewerIds: ['b'], s: { n: 2 } })).toEqual([['k:s', 'k:n']]);
    expect(mistChangeKeys({}, { list: [{ id: 'a', v: 1 }] })).toEqual([['k:list', 'i:a']]);
    expect(mistChangeKeys({ list: [{ id: 'a', v: 1 }] }, {})).toEqual([['k:list', 'i:a']]);
    expect(mistChangeKeys({}, { tags: ['x'] })).toEqual([['k:tags']]);
    expect(mistChangeKeys({}, { list: Array.from({ length: 2001 }, (_, i) => ({ id: String(i) })) })).toBeNull();
    expect(mistChangeKeys({ list: [] }, { list: Array.from({ length: 2001 }, (_, i) => ({ id: String(i) })) })).toBeNull();
  });

  it('快照签发、过账、结账与退税申报命令拒绝基于陈旧版本静默自动合并 (P0-4)', async () => {
    auth.users.get('owner')!.permissions.push('sensitive:tax_base', 'suppliers:read');
    const repo = repoFor(db), id = await sharedWorkspace(repo);
    await repo.execute(owner, id, note('advance-rev', 0, '推进版本'));
    for (const type of [
      'order.document.generate',
      'fulfillment.documents.generate',
      'development.trimTask.notice',
      'fxrate.reval.post',
      'finance.period.close',
      'rebate.claim.file',
    ]) {
      await expect(repo.execute(owner, id, {
        requestId: 'stale-' + type,
        expectedRevision: 0,
        command: { type, payload: {} } as any,
      })).rejects.toMatchObject({ code: 'REVISION_CONFLICT', status: 409, message: expect.stringContaining('重新确认') });
    }
    expect(db.workspaces.get(id).revision).toBe(1);
  });

  it('自然键集合按业务键精准生成冲突键，periodCloses 保持整表串行护栏，未初始化可选集合首写并发不误报 409 (P1-1)', async () => {
    // 1) 自然键精准 diff：teamScopes(teamId)、productionFacts(productionId)、shippingTerms(orderId)、memberGroups/members(userId)
    expect(mistChangeKeys(
      { teamScopes: [{ teamId: 't1', picks: [] }] },
      { teamScopes: [{ teamId: 't1', picks: [] }, { teamId: 't2', picks: [] }] },
    )).toEqual([['k:teamScopes', 'i:t2']]);
    expect(mistChangeKeys(
      { fulfillment: { productionFacts: [{ productionId: 'p1', pct: 10 }], shippingTerms: [{ orderId: 'o1', mode: 'sea' }] } },
      { fulfillment: { productionFacts: [{ productionId: 'p1', pct: 10 }, { productionId: 'p2', pct: 20 }], shippingTerms: [{ orderId: 'o1', mode: 'sea' }, { orderId: 'o2', mode: 'air' }] } },
    )).toEqual([['k:fulfillment', 'k:productionFacts', 'i:p2'], ['k:productions', 'i:p2'], ['k:fulfillment', 'k:shippingTerms', 'i:o2'], ['k:orders', 'i:o2']]);
    expect(mistChangeKeys(
      { memberGroups: [{ userId: 'u1', groups: ['fabric'] }], members: [{ userId: 'u1', name: '甲' }] },
      { memberGroups: [{ userId: 'u1', groups: ['fabric'] }, { userId: 'u2', groups: ['garment'] }], members: [{ userId: 'u1', name: '甲' }, { userId: 'u2', name: '乙' }] },
    )).toEqual([['k:memberGroups', 'i:u2'], ['k:members', 'i:u2']]);
    // periodCloses 故意不拆自然键，保持整表串行安全护栏
    expect(mistChangeKeys(
      { periodCloses: [{ month: '2026-09' }] },
      { periodCloses: [{ month: '2026-09' }, { month: '2026-10' }] },
    )).toEqual([['k:periodCloses']]);
    // 2) 未初始化可选集合首写并发：两人基于同一版本向原本 undefined 的 rfqs 分别新增记录，均成功无 409
    const optContract: MistContract = {
      ...testContract,
      applyMistCommand: (state: any, command: any, context: any) => {
        if (command.type === 'rfq.add') {
          (state.rfqs ||= []).push({ id: command.payload.id, title: command.payload.title });
          return { state, result: { id: command.payload.id } };
        }
        return testContract.applyMistCommand(state, command, context);
      },
    };
    const repo = repoFor(db, optContract), id = await sharedWorkspace(repo);
    expect(db.workspaces.get(id).state.rfqs).toBeUndefined();
    const first = await repo.execute(owner, id, { requestId: 'rfq-1', expectedRevision: 0, command: { type: 'rfq.add', payload: { id: 'rfq-a', title: '甲询价' } } });
    const second = await repo.execute(other, id, { requestId: 'rfq-2', expectedRevision: 0, command: { type: 'rfq.add', payload: { id: 'rfq-b', title: '乙询价' } } });
    expect(first.receipt.revision).toBe(1);
    expect(second.receipt.revision).toBe(2);
    expect(db.workspaces.get(id).state.rfqs.map((r: any) => r.id)).toEqual(['rfq-a', 'rfq-b']);
  });

  it('shipmentReadKeys 与 qcReportReadKeys 收窄至关联 orderId/productionId，他单 shippingTerms/productionFacts 并发不阻塞 (P1-1)', async () => {
    const all = [...new Set(MIST_READ_SECTIONS.flatMap(section => section.permissions)), 'orders:write', 'shipments:write', 'production:write', 'qc:garment_chain:write'];
    auth.users.get('owner')!.permissions = all; auth.users.get('other')!.permissions = all;
    const repo = repoFor(db, contract), created = await repo.create(owner, { name: 'Narrow keys', seed: 'empty' });
    const f = shipmentFixture();
    f.approveOrder();
    const state = structuredClone(f.state);
    // 构造另一张无交集订单 o-other 与另一条生产分支 p-other
    const otherOrder = structuredClone(state.orders[0]);
    otherOrder.id = 'o-other'; otherOrder.code = 'SO-OTHER';
    state.orders.push(otherOrder);
    state.memberIds = ['other'];
    db.workspaces.get(created.id).state = state;

    // 并发：other 先登记 o-other 的 shippingTerms，owner 基于旧版本登记 f.orderId 的 shippingTerms，应互不阻塞自动合并
    await repo.execute(other, created.id, {
      requestId: 'terms-other', expectedRevision: 0,
      command: { type: 'fulfillment.shipments.sourceTerms', payload: { orderId: 'o-other', consignee: '乙仓', partialAllowed: true, mode: 'sea', confirmedAt: '2026-10-13', evidence: '乙合同' } } as any,
    });
    const merged = await repo.execute(owner, created.id, {
      requestId: 'terms-mine', expectedRevision: 0,
      command: { type: 'fulfillment.shipments.sourceTerms', payload: { orderId: f.orderId, consignee: '甲仓', partialAllowed: true, mode: 'sea', confirmedAt: '2026-10-13', evidence: '甲合同' } } as any,
    });
    expect(merged.receipt.revision).toBe(2);
    expect(db.workspaces.get(created.id).state.fulfillment.shippingTerms.map((t: any) => t.orderId).sort()).toEqual([f.orderId, 'o-other'].sort());
  });

  it('W176: ordinary agent proposal confirmation checks shipmentReadKeys against sourceRevision even with latest revision', async () => {
    const all = [...new Set(MIST_READ_SECTIONS.flatMap(section => section.permissions)), 'orders:write', 'shipments:write', 'ai:chat', 'ai:write:medium'];
    auth.users.get('owner')!.permissions = all; auth.users.get('other')!.permissions = all;
    const repo = repoFor(db, contract), created = await repo.create(owner, { name: 'Proposal read keys', seed: 'empty' });
    const f = shipmentFixture();
    f.approveOrder();
    const state = structuredClone(f.state);
    const otherOrder = structuredClone(state.orders[0]);
    otherOrder.id = 'o-other'; otherOrder.code = 'SO-OTHER';
    state.orders.push(otherOrder);
    state.memberIds = ['other'];
    db.workspaces.get(created.id).state = state;

    const agent = { ...owner, actorKind: 'agent' as const, agentSessionId: 'sess-w176', agentMode: 'operate' as const };
    const createdProp = await repo.execute(agent, created.id, {
      requestId: 'prop-terms-1', expectedRevision: 0,
      command: {
        type: 'agent.proposal.create',
        payload: {
          command: { type: 'fulfillment.shipments.sourceTerms', payload: { orderId: f.orderId, consignee: '甲仓', partialAllowed: true, mode: 'sea', confirmedAt: '2026-10-13', evidence: '甲合同' } },
          summary: ['登记出运条款'],
        },
      } as any,
    });
    const propId = createdProp.receipt.result.id as string;
    const stored = db.workspaces.get(created.id).state.agentProposals.find((p: any) => p.id === propId);
    expect(stored.taskId).toBeUndefined();
    expect(stored.sourceRevision).toBe(0);

    // 1. 无关订单更新不影响确认：针对 o-other 的提议在 f.orderId 未变时正常确认（而针对 f.orderId 的 propId 不受 o-other 更新影响）
    const targetItemId = db.workspaces.get(created.id).state.orders.find((o: any) => o.id === f.orderId).checklist[0].id;
    const createdOtherProp = await repo.execute(agent, created.id, {
      requestId: 'prop-terms-other', expectedRevision: createdProp.receipt.revision,
      command: {
        type: 'agent.proposal.create',
        payload: {
          command: { type: 'fulfillment.shipments.sourceTerms', payload: { orderId: 'o-other', consignee: '乙仓', partialAllowed: true, mode: 'sea', confirmedAt: '2026-10-13', evidence: '乙合同' } },
          summary: ['登记无关订单出运条款'],
        },
      } as any,
    });
    const unrelated = await repo.execute(other, created.id, {
      requestId: 'update-target-order-unrelated-to-other', expectedRevision: createdOtherProp.receipt.revision,
      command: { type: 'order.checklist', payload: { orderId: f.orderId, itemId: targetItemId, done: true } } as any,
    });
    // 2. f.orderId 的更新对针对 o-other 的提议无交集：即使传入最新 revision 也正常确认
    const otherPropId = createdOtherProp.receipt.result.id as string;
    const okConfirmed = await repo.execute(owner, created.id, {
      requestId: 'confirm-unrelated-ok', expectedRevision: unrelated.receipt.revision,
      command: { type: 'agent.proposal.confirm', payload: { id: otherPropId } } as any,
    });
    expect(okConfirmed.receipt.revision).toBe(unrelated.receipt.revision + 1);
    expect(db.workspaces.get(created.id).state.agentProposals.find((p: any) => p.id === otherPropId).state).toBe('confirmed');

    // 3. 关联订单 f.orderId 已在 rev 3 更新（仅 hit shipmentReadKeys 读键，未改 shippingTerms），即使确认请求传最新 revision，也须 409 REVISION_CONFLICT
    await expect(repo.execute(owner, created.id, {
      requestId: 'confirm-stale-read-key', expectedRevision: okConfirmed.receipt.revision,
      command: { type: 'agent.proposal.confirm', payload: { id: propId } } as any,
    })).rejects.toMatchObject({ status: 409, code: 'REVISION_CONFLICT' });
    expect(db.workspaces.get(created.id).state.agentProposals.find((p: any) => p.id === propId).state).toBe('pending');
  });
});

it('allocates distinct supplier codes for concurrent creators and keeps the code on receipt replay',async()=>{
 const permissions=[...new Set(MIST_READ_SECTIONS.flatMap(section=>section.permissions)),'suppliers:write'];
 auth.users.get('owner')!.permissions=permissions;auth.users.get('other')!.permissions=permissions;
 const repo=repoFor(db,contract),workspace=await repo.create(owner,{name:'Supplier numbering',seed:'empty'});
 db.workspaces.get(workspace.id).state.memberIds=['other'];
 const save=(requestId:string,name:string)=>({requestId,expectedRevision:0,command:{type:'market.supplier.save',payload:{input:{name,type:'成衣加工'}}} as const});
 const first=save('supplier-a','Factory A'),second=save('supplier-b','Factory B');
 const results=await Promise.all([repo.execute(owner,workspace.id,first),repo.execute(other,workspace.id,second)]);
 const suppliers=db.workspaces.get(workspace.id).state.market.suppliers;
 expect(new Set(suppliers.map((s:any)=>s.code)).size).toBe(2);
 for(const supplier of suppliers)expect(supplier.code).toMatch(/^SUP-000[12]$/);
 const replay=await repo.execute(owner,workspace.id,first);
 expect(replay.replayed).toBe(true);expect(replay.receipt.result).toEqual(results[0].receipt.result);
 expect(db.workspaces.get(workspace.id).state.market.suppliers).toHaveLength(2);
});
