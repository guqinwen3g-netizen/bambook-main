/** 自动规则的长期可靠性：大邮箱不重复触发、待本人回答时不叠加、过期任务不卡住规则、意外失败持续后停用并写明原因。 */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { applyMistCommand, createMistState, mistCommandPermission } from '../shared/mistWorkspace';
import { SYSTEM_ROLE_IDS } from '../_shared/rolePermissionMatrix';
import { MemoryMistDatabase, testAuthority } from './__tests__/support';
import { MistRepository } from './repository';
import { MistPrivateFiles } from './files';
import { MistAutomationWorker } from './agentAutomationWorker';
import { AUTOMATION_HASH, automationInstructions, automationRecord, evaluateAutomation, shouldCommitAutomation, type AutomationRecord } from './agentAutomations';
import { TASK_FIELD } from './agentTasks';

const DAY = 86400_000, t0 = Date.parse('2026-11-07T03:00:00Z');
const rule = (over: Partial<AutomationRecord> = {}): AutomationRecord => ({ schemaVersion: 1, id: 'r', workspaceId: 'w', ownerId: 'u', ownerName: 'u', version: 1, name: '新邮件', trigger: 'new_mail', time: '00:00', instructions: '整理', enabled: true, createdAt: '', updatedAt: '', seen: [], primed: false, runs: [], ...over });
const inbox = (n: number, from: number, step = 60_000) => ({ email: { messages: Array.from({ length: n }, (_, i) => ({ id: 'm' + i, folder: 'inbox', subject: 's' + i, at: new Date(from + i * step).toISOString() })) } }) as any;

it('never re-fires old mail outside the watched window, but still catches late mail inside it', () => {
  let c = rule();
  const big = inbox(2000, t0 - 30 * DAY, 20 * 60_000); // 2000 封，跨约 28 天
  let d = evaluateAutomation(c, big, t0); expect(d.fire).toBeUndefined(); c = { ...c, ...d.next };
  for (let tick = 0; tick < 3; tick++) { d = evaluateAutomation(c, big, t0 + tick * 30_000); expect(d.fire).toBeUndefined(); c = { ...c, ...d.next }; }
  expect(c.seen).not.toContain('m0');
  const newest = Math.max(...big.email.messages.map((m: any) => Date.parse(m.at)));
  const withNew = { email: { messages: [...big.email.messages, { id: 'new', folder: 'inbox', subject: '新询价', at: new Date(newest + 60_000).toISOString() }, { id: 'late', folder: 'inbox', subject: '迟到', at: new Date(newest - 2 * DAY).toISOString() }, { id: 'ancient', folder: 'inbox', subject: '旧邮件', at: new Date(newest - 20 * DAY).toISOString() }] } } as any;
  d = evaluateAutomation(c, withNew, t0 + 120_000);
  expect(d.fire?.detail).toBe('2 封新邮件'); expect(d.fire?.facts).toContain('新询价'); expect(d.fire?.facts).toContain('迟到'); expect(d.fire?.facts).not.toContain('旧邮件');
  expect(d.fire?.sources).toEqual(['new','late'].map(id => ({path:'email.messages', id, partial:false, coverage:[]})));
  c = { ...c, ...d.next };
  expect(evaluateAutomation(c, withNew, t0 + 150_000).fire).toBeUndefined();
});

it('primes every event when the authorized baseline has 3001 rows in one window', () => {
  const c = rule();
  const visible = inbox(3001, t0, 0);
  const first = evaluateAutomation(c, visible, t0);
  expect(first.fire).toBeUndefined();
  let current = { ...c, ...first.next };
  for (let tick = 1; tick <= 3; tick++) {
    const unchanged = evaluateAutomation(current, visible, t0 + tick * 30000);
    expect(unchanged.fire).toBeUndefined();
    expect(shouldCommitAutomation(current, unchanged, t0 + tick * 30000)).toBe(false);
    current = { ...current, ...unchanged.next };
  }
  expect(current.seen).toHaveLength(3001);
});

it.each(['legacy', 'current'] as const)('does not replay a %s seen event after it becomes visible again', kind => {
  const c = rule({ primed: true, since: t0, seen: ['m0'] });
  const visible = inbox(1, t0);
  const current = kind === 'legacy' ? c : { ...c, ...evaluateAutomation(rule(), visible, t0).next };
  const hidden = evaluateAutomation(current, inbox(0, t0), t0 + 30000);
  expect(hidden.fire).toBeUndefined();
  const restored = evaluateAutomation({ ...current, ...hidden.next }, visible, t0 + 60000);
  expect(restored.fire).toBeUndefined();
  expect(restored.next.seen).toEqual(['m0']);
});

it('keeps hidden events at the exact cutoff and prunes them once they can no longer be eligible', () => {
  const c = rule();
  const primed = evaluateAutomation(c, inbox(1, t0), t0);
  const later = (id: string, at: number) => ({ id, folder: 'inbox', subject: '模拟邮件', at: new Date(at).toISOString() });
  const atBoundary = later('boundary', t0 + 7 * DAY);
  const boundary = evaluateAutomation({ ...c, ...primed.next }, { email: { messages: [atBoundary] } } as any, t0 + 7 * DAY);
  expect(boundary.next.seen).toContain('m0');
  const afterBoundary = later('after', t0 + 7 * DAY + 1);
  const advanced = evaluateAutomation({ ...c, ...boundary.next }, { email: { messages: [atBoundary, afterBoundary] } } as any, t0 + 7 * DAY + 1);
  expect(advanced.next.seen).not.toContain('m0');
  const restored = evaluateAutomation({ ...c, ...advanced.next }, { email: { messages: [later('m0', t0), atBoundary, afterBoundary] } } as any, t0 + 7 * DAY + 2);
  expect(restored.fire).toBeUndefined();
});

it('does not replay a known event whose date is corrected forward across the old window', () => {
  const first = rule();
  const seed = inbox(1, t0);
  const primed = { ...first, ...evaluateAutomation(first, seed, t0).next };
  const correctedAt = t0 + 8 * DAY;
  const corrected = inbox(1, correctedAt);
  const scan = evaluateAutomation(primed, corrected, correctedAt);
  expect(scan.fire).toBeUndefined();
  expect(scan.next.seen).toEqual(['m0']);
  expect(scan.next.seenEventTimes).toEqual([correctedAt]);
  expect(evaluateAutomation({ ...primed, ...scan.next }, corrected, correctedAt + 30000).fire).toBeUndefined();
});

it('retains known IDs when a legacy writer leaves mismatched timestamp metadata', () => {
  const c = rule();
  const primed = evaluateAutomation(c, inbox(1, t0), t0);
  const since = t0 + 7 * DAY + 1;
  const changedByLegacy = { ...c, ...primed.next, seen: ['legacy-id'], since };
  const hidden = evaluateAutomation(changedByLegacy, inbox(0, t0), since);
  expect(hidden.next.seen).toEqual(['legacy-id']);
  expect(hidden.next.seenEventTimes).toEqual([null]);

  const message = { id: 'legacy-id', folder: 'inbox', subject: '恢复可见', at: new Date(since).toISOString() };
  const restored = evaluateAutomation({ ...changedByLegacy, ...hidden.next }, { email: { messages: [message] } } as any, since);
  expect(restored.fire).toBeUndefined();
  expect(restored.next.seenEventTimes).toEqual([since]);
});

it('re-primes an older rule that has no time watermark instead of firing on its backlog', () => {
  const c = rule({ primed: true, seen: ['m1'] });
  const d = evaluateAutomation(c, inbox(800, t0 - 10 * DAY), t0);
  expect(d.fire).toBeUndefined(); expect(d.next.primed).toBe(true); expect(typeof d.next.since).toBe('number');
});

it('binds only the shown new receipt sources', () => {
  const c = rule({ trigger:'new_receipt', primed:true, since:t0, seen:['old'] });
  const receipts = [{id:'old', date:new Date(t0).toISOString()}, {id:'new', date:new Date(t0+1).toISOString()}];
  const decision = evaluateAutomation(c, {receipts} as any, t0 + 10);
  expect(decision.fire?.facts).toContain('receipt_record new');
  expect(decision.fire?.sources).toEqual([{path:'receipts', id:'new', partial:false, coverage:[]}]);
});

it('keeps unassigned receipts eligible when a burst would advance the time window', () => {
  const c = rule({ trigger: 'new_receipt', primed: true, since: t0 });
  const receipts = Array.from({ length: 21 }, (_, index) => ({
    id: 'receipt-' + index, date: new Date(index === 0 ? t0 + 46 * DAY : t0 + index).toISOString(),
  }));
  const state = { receipts } as any;
  const first = evaluateAutomation(c, state, t0 + 46 * DAY);
  expect(first.fire?.detail).toBe('20 笔新到账');
  expect(first.fire?.sources.map(row => row.id)).toEqual(receipts.slice(0, 20).map(row => row.id));
  expect(first.next.seen).not.toContain('receipt-20');
  expect(first.next.since).toBe(t0);

  const next = { ...c, ...first.next };
  const second = evaluateAutomation(next, state, t0 + 46 * DAY);
  expect(second.fire?.detail).toBe('1 笔新到账');
  expect(second.fire?.sources.map(row => row.id)).toEqual(['receipt-20']);
  expect(second.next.since).toBe(t0 + 46 * DAY);
  expect(evaluateAutomation({ ...next, ...second.next }, state, t0 + 46 * DAY).fire).toBeUndefined();
});

it('admits mail facts only when the whole fact fits the final task instructions', () => {
  const c = rule({ name: '名'.repeat(40), instructions: '要求'.repeat(1000), primed: true, since: t0 });
  const messages = Array.from({ length: 20 }, (_, index) => ({
    id: 'mail-' + String(index).padStart(31, '0'), folder: 'inbox',
    subject: '新邮件正文'.repeat(15) + String(index).padStart(5, '0'), at: new Date(t0 + index).toISOString(),
  }));
  const state = { email: { messages } } as any;
  const first = evaluateAutomation(c, state, t0);
  const count = first.fire!.sources.length;
  expect(count).toBeGreaterThan(0);
  expect(count).toBeLessThan(20);
  expect(first.fire?.detail).toBe(`${count} 封新邮件`);
  const instructions = automationInstructions(c, first.fire!.facts);
  expect(instructions).toContain(c.instructions);
  expect(instructions.length).toBeLessThanOrEqual(4000);
  expect(instructions.endsWith(messages[count - 1].subject)).toBe(true);
  expect(first.next.seen).toEqual(messages.slice(0, count).map(row => row.id));

  const next = { ...c, ...first.next };
  const second = evaluateAutomation(next, state, t0);
  expect(second.fire?.sources.map(row => row.id)).toEqual(messages.slice(count).map(row => row.id));
  expect(evaluateAutomation({ ...next, ...second.next }, state, t0).fire).toBeUndefined();
});

it('keeps sources and amounts without letting a long payer name take the entire batch', () => {
  const c = rule({ trigger: 'new_receipt', instructions: '读'.repeat(2000), primed: true, since: t0 });
  const receipts = [
    { id: 'long-payer', payer: '长'.repeat(8000), amount: 560, currency: 'CNY', date: new Date(t0).toISOString() },
    { id: 'next-payer', payer: '模拟付款方', amount: 10, currency: 'USD', date: new Date(t0).toISOString() },
  ];
  const decision = evaluateAutomation(c, { receipts } as any, t0);
  expect(decision.fire?.sources.map(row => row.id)).toEqual(['long-payer', 'next-payer']);
  expect(automationInstructions(c, decision.fire!.facts)).toMatch(/… 560 CNY\nreceipt_record next-payer：模拟付款方 10 USD$/);
});

const company = '11111111-1111-4111-8111-111111111111', now = Date.parse('2026-11-07T03:00:00Z');
let directory: string, db: MemoryMistDatabase, repo: MistRepository, auth: ReturnType<typeof testAuthority>, workspaceId: string, worker: MistAutomationWorker;
const clerk = (): any => ({ userId: 'clerk', displayName: 'Clerk', roleIds: [SYSTEM_ROLE_IDS.SUPER_ADMIN + '@' + company], roles: [], companyId: company, authorizationLoaded: true, iat: Math.floor(now / 1000) - 60 });
beforeEach(async () => {
  directory = await mkdtemp(path.join(tmpdir(), 'agent-automation-')); db = new MemoryMistDatabase(); auth = testAuthority();
  auth.users.set('clerk', { active: true, permissions: ['ai:chat', 'orders:read', 'relations:read'] }); db.companyMembers.push({ companyId: company, userId: 'clerk', status: 'active' } as any);
  const state = createMistState({ id: randomUUID, now: new Date(now).toISOString(), actorId: 'clerk', actorName: 'Clerk' }, 'empty');
  workspaceId = randomUUID(); db.workspaces.set(workspaceId, { id: workspaceId, ownerId: 'other', companyId: company, slug: 'company@' + company, name: 'Company', revision: 1, state, createdAt: new Date(), updatedAt: new Date() });
  repo = new MistRepository(db as any, { createMistState, applyMistCommand, mistCommandPermission } as any, new MistPrivateFiles(directory), auth.authorize as any);
  repo.setPlatformTaskRuntime(() => true);
  worker = new MistAutomationWorker(repo, { make: () => 'bma1_test', localActor:clerk, now: () => now });
});
afterEach(async () => { vi.restoreAllMocks(); await rm(directory, { recursive: true, force: true }); });

const taskRow = (taskId: string) => [...db.receipts.values()].find((r: any) => r.result?.[TASK_FIELD]?.id === taskId);
const storedTasks = () => [...db.receipts.values()].flatMap(row => row.result?.[TASK_FIELD] ? [row.result[TASK_FIELD]] : []);

async function scheduledRule() {
  const saved = await repo.saveAutomation(clerk(), workspaceId, undefined, {
    name: '每日汇总', trigger: 'daily', time: '00:00', instructions: '汇总待办',
  });
  const [job] = (await repo.dueAutomations(10)).jobs;
  return { saved, actor: await worker.actor(job.authority) };
}

function afterScheduleRead(action: () => Promise<void>) {
  const boundary = repo as unknown as {transact: (run: (...args: any[]) => Promise<unknown>) => Promise<unknown>};
  const transact = boundary.transact.bind(repo);
  return vi.spyOn(boundary, 'transact').mockImplementationOnce(async run => {
    const read = await transact(run);
    await action();
    return read;
  });
}

it.each(['pause', 'reschedule', 'delete'] as const)('does not queue a stale run when the owner wins the race to %s', async action => {
  const { saved, actor } = await scheduledRule();
  afterScheduleRead(async () => {
    if (action === 'pause') await repo.setAutomationEnabled(clerk(), workspaceId, saved.id, { enabled: false, expectedVersion: saved.version });
    if (action === 'reschedule') await repo.saveAutomation(clerk(), workspaceId, saved.id, {
      name: saved.name, trigger: saved.trigger, time: '23:59', instructions: '按新时间汇总', enabled: true, expectedVersion: saved.version,
    });
    if (action === 'delete') await repo.removeAutomation(clerk(), workspaceId, saved.id, saved.version);
  });

  expect(await repo.runAutomation(actor, workspaceId, saved.id, () => 'bma1_test', now)).toEqual({ fired: false });
  expect(storedTasks()).toEqual([]);
  const {items} = await repo.listAutomations(clerk(), workspaceId);
  if (action === 'delete') expect(items).toEqual([]);
  else expect(items).toEqual([expect.objectContaining({ version: saved.version + 1, runs: [],
    enabled: action === 'reschedule', time: action === 'reschedule' ? '23:59' : saved.time,
  })]);
});

it('records exactly one run when two schedulers evaluate the same rule version', async () => {
  const {saved, actor} = await scheduledRule();
  let competing: Awaited<ReturnType<MistRepository['runAutomation']>> | undefined;
  afterScheduleRead(async () => { competing = await repo.runAutomation(actor, workspaceId, saved.id, () => 'bma1_test', now); });
  const result = await repo.runAutomation(actor, workspaceId, saved.id, () => 'bma1_test', now);
  expect([competing?.fired, result.fired]).toEqual([true, false]);
  expect(storedTasks()).toHaveLength(1);
  const [current] = (await repo.listAutomations(clerk(), workspaceId)).items;
  expect(current.runs).toEqual([expect.objectContaining({ taskId: competing?.taskId })]);
});

it('keeps a receipt burst behind its paused predecessor across a scheduler restart', async () => {
  auth.users.get('clerk')!.permissions.push('invoices:read', 'vouchers:read');
  const receipts = Array.from({ length: 22 }, (_, index) => ({
    id: 'sim-receipt-' + index,
    code: 'SIM-' + index,
    date: new Date(now + index).toISOString(),
    payer: '模拟付款方',
    amount: 10,
    remaining: 10,
    currency: 'CNY',
    ref: 'SIM-BURST-' + index,
    state: 'unmatched' as const,
  }));
  db.workspaces.get(workspaceId)!.state.receipts = receipts.slice(0, 1);
  const saved = await repo.saveAutomation(clerk(), workspaceId, undefined, {
    name: '新到账批次', trigger: 'new_receipt', instructions: '核对本次到账',
  });
  const [job] = (await repo.dueAutomations(10)).jobs;
  const scheduler = () => new MistAutomationWorker(repo, { make: () => 'bma1_test', localActor: clerk, now: () => now + 30000 });
  const actor = await scheduler().actor(job.authority);
  expect(await repo.runAutomation(actor, workspaceId, saved.id, () => 'bma1_test', now)).toEqual({ fired: false });
  db.workspaces.get(workspaceId)!.state.receipts = receipts;

  let competing: Awaited<ReturnType<MistRepository['runAutomation']>> | undefined;
  afterScheduleRead(async () => { competing = await repo.runAutomation(actor, workspaceId, saved.id, () => 'bma1_test', now); });
  expect(await repo.runAutomation(actor, workspaceId, saved.id, () => 'bma1_test', now)).toEqual({ fired: false });
  expect(competing?.fired).toBe(true);
  expect(storedTasks()).toHaveLength(1);
  expect(storedTasks()[0].sources.map((source: {id: string}) => source.id)).toEqual(receipts.slice(1, 21).map(row => row.id));

  const restarted = scheduler();
  await restarted.tick();
  expect(storedTasks()).toHaveLength(1);
  const first = storedTasks()[0];
  const paused = await repo.changeAgentTask(clerk(), workspaceId, first.id, 'pause', {
    version: first.controlVersion, requestId: randomUUID(),
  });
  expect(paused.state).toBe('paused');
  await restarted.tick();
  await restarted.tick();
  expect(storedTasks()).toHaveLength(1);
  expect((await automationRecord(db, workspaceId, saved.id)).value.seen).not.toContain(receipts[21].id);
  const resumed = await repo.changeAgentTask(clerk(), workspaceId, first.id, 'resume', {
    version: paused.version, requestId: randomUUID(),
  });
  expect(resumed.state).toBe('queued');
  await restarted.tick();
  expect(storedTasks()).toHaveLength(1);
  taskRow(first.id)!.result[TASK_FIELD].state = 'succeeded';
  await restarted.tick();
  expect(storedTasks()).toHaveLength(2);
  expect(storedTasks()[1].sources.map((source: {id: string}) => source.id)).toEqual([receipts[21].id]);
  taskRow(storedTasks()[1].id)!.result[TASK_FIELD].state = 'succeeded';
  await restarted.tick();
  expect(storedTasks()).toHaveLength(2);
  const [current] = (await repo.listAutomations(clerk(), workspaceId)).items;
  expect(current.runs.map(run => run.detail)).toEqual(['1 笔新到账', '20 笔新到账']);
});

it('keeps event observations across pause and same-trigger edits but resets them on a trigger change', async () => {
  auth.users.get('clerk')!.permissions.push('invoices:read', 'vouchers:read', 'emails:read');
  const firstReceipt = {
    id: 'seen-before-pause', code: 'SIM-1', date: new Date(now).toISOString(), payer: '模拟付款方',
    amount: 10, remaining: 10, currency: 'CNY', ref: 'SIM-PAUSE', state: 'unmatched' as const,
  };
  db.workspaces.get(workspaceId)!.state.receipts = [firstReceipt];
  const saved = await repo.saveAutomation(clerk(), workspaceId, undefined, {
    name: '到账观察', trigger: 'new_receipt', instructions: '核对本次到账',
  });
  const scheduler = new MistAutomationWorker(repo, { make: () => 'bma1_test', localActor: clerk, now: () => now });
  await scheduler.tick();
  const original = (await automationRecord(db, workspaceId, saved.id)).value;
  expect(original.seen).toEqual([firstReceipt.id]);
  expect(original.seenEventTimes).toEqual([now]);

  const paused = await repo.setAutomationEnabled(clerk(), workspaceId, saved.id, { enabled: false, expectedVersion: original.version });
  const nextReceipt = { ...firstReceipt, id: 'arrived-during-pause', code: 'SIM-2', ref: 'SIM-AFTER-PAUSE' };
  db.workspaces.get(workspaceId)!.state.receipts.push(nextReceipt);
  await scheduler.tick();
  expect(storedTasks()).toEqual([]);
  const edited = await repo.saveAutomation(clerk(), workspaceId, saved.id, {
    name: '到账观察', trigger: 'new_receipt', instructions: '核对本次各笔到账', enabled: false, expectedVersion: paused.version,
  });
  expect((await automationRecord(db, workspaceId, saved.id)).value).toMatchObject({
    seen: [firstReceipt.id], seenEventTimes: [now], seenEventIdsHash: original.seenEventIdsHash,
  });

  await repo.setAutomationEnabled(clerk(), workspaceId, saved.id, { enabled: true, expectedVersion: edited.version });
  await scheduler.tick();
  expect(storedTasks()).toHaveLength(1);
  expect(storedTasks()[0].sources.map((source: {id: string}) => source.id)).toEqual([nextReceipt.id]);
  taskRow(storedTasks()[0].id)!.result[TASK_FIELD].state = 'succeeded';
  const ran = (await automationRecord(db, workspaceId, saved.id)).value;
  await repo.saveAutomation(clerk(), workspaceId, saved.id, {
    name: '邮件观察', trigger: 'new_mail', instructions: '整理新邮件', expectedVersion: ran.version,
  });
  const changed = (await automationRecord(db, workspaceId, saved.id)).value;
  expect(changed).toMatchObject({ seen: [], primed: false });
  expect(changed.seenEventTimes).toBeUndefined();
  expect(changed.seenEventIdsHash).toBeUndefined();
  await scheduler.tick();
  expect(storedTasks()).toHaveLength(1);
  expect((await automationRecord(db, workspaceId, saved.id)).value).toMatchObject({ seen: [], primed: true });
});

it.each(['postponed', 'updated', 'access revoked'] as const)('uses current order facts at enqueue when the first read becomes %s', async change => {
  const ws = db.workspaces.get(workspaceId)!;
  const demo = createMistState({ id:randomUUID, now:new Date(now).toISOString(), actorId:'clerk', actorName:'Clerk' });
  const order = { ...demo.orders[0], code:'SYN-ORDER-DUE', due:'2026-11-07', state:'生产中', ownerId:'clerk' };
  ws.state = { ...ws.state, orders:[order] };
  const saved = await repo.saveAutomation(clerk(), workspaceId, undefined, {
    name:'近期交期', trigger:'due_soon', time:'00:00', instructions:'提醒当前交期',
  });
  const [job] = (await repo.dueAutomations(10)).jobs;
  const actor = await worker.actor(job.authority);
  afterScheduleRead(async () => {
    if (change === 'access revoked') auth.users.get('clerk')!.permissions = ['ai:chat'];
    else {
      const current = db.workspaces.get(workspaceId)!;
      current.state.orders[0].due = change === 'updated' ? '2026-11-09' : '2026-12-01';
      current.revision++;
    }
  });

  const result = await repo.runAutomation(actor, workspaceId, saved.id, () => 'bma1_test', now);
  expect(result.fired).toBe(change === 'updated');
  if (change === 'updated') {
    const task=storedTasks()[0];
    expect(task.dueOrderScope?.orderIds).toEqual([order.id]);
    expect(await repo.dueOrdersForTask(clerk(), workspaceId, task.id, 0)).toMatchObject({
      items:[{id:order.id,code:'SYN-ORDER-DUE',due:'2026-11-09'}],total:1,
    });
  } else {
    expect(storedTasks()).toEqual([]);
    expect((await repo.listAutomations(clerk(), workspaceId)).items[0].runs).toEqual([]);
  }
});

it('pages one complete daily due-order scope and hides it if an order leaves the authorized sources', async()=>{
  const ws=db.workspaces.get(workspaceId)!;
  const demo=createMistState({id:randomUUID,now:new Date(now).toISOString(),actorId:'clerk',actorName:'Clerk'});
  const orders=Array.from({length:21},(_,index)=>({...demo.orders[0],id:'due-'+String(index).padStart(2,'0'),
    code:'SYN-DUE-'+index,due:index===20?'2026-11-01':'2026-11-09',state:'生产中' as const,ownerId:'clerk'}));
  ws.state={...ws.state,orders};
  const saved=await repo.saveAutomation(clerk(),workspaceId,undefined,{name:'近期交期',trigger:'due_soon',time:'00:00',instructions:'核对全部交期'});
  await worker.tick();
  const task=storedTasks()[0];
  expect(task.dueOrderScope.orderIds).toEqual([orders[20].id,...orders.slice(0,20).map(order=>order.id)]);
  expect(task.scopeHash).toMatch(/^due-order-scope:[a-f0-9]{64}$/);
  expect(await repo.getAgentTask(clerk(),workspaceId,task.id)).toMatchObject({dueOrderCount:21});
  const first=await repo.dueOrdersForTask(clerk(),workspaceId,task.id,0);
  expect(first).toMatchObject({total:21,nextOffset:20});
  expect(first.items[0].code).toBe('SYN-DUE-20');
  expect(first.items).toHaveLength(20);
  expect(await repo.dueOrdersForTask(clerk(),workspaceId,task.id,20,first.revision)).toMatchObject({items:[{code:'SYN-DUE-19'}],total:21});
  const current=db.workspaces.get(workspaceId)!;
  current.state.orders[0].due='2026-11-10';
  current.revision++;
  await expect(repo.dueOrdersForTask(clerk(),workspaceId,task.id,20,first.revision)).rejects.toMatchObject({status:409});
  taskRow(task.id)!.result[TASK_FIELD].state='succeeded';
  taskRow(task.id)!.result[TASK_FIELD].result='已核对 SYN-DUE-20';
  await worker.tick();
  expect((await repo.listAutomations(clerk(),workspaceId)).items[0].runs).toMatchObject([{taskId:task.id,detail:'21 张订单交期临近'}]);
  db.workspaces.get(workspaceId)!.state.orders=orders.filter(order=>order.id!==orders[19].id);
  await expect(repo.dueOrdersForTask(clerk(),workspaceId,task.id,0)).rejects.toMatchObject({status:403});
  const restricted=await repo.getAgentTask(clerk(),workspaceId,task.id);
  expect(restricted).toMatchObject({contentRestricted:true,result:''});
  expect(restricted).not.toHaveProperty('dueOrderCount');
});

it('rolls back task creation and event acceptance when the rule cannot commit', async () => {
  auth.users.get('clerk')!.permissions.push('invoices:read', 'vouchers:read');
  const saved = await repo.saveAutomation(clerk(), workspaceId, undefined, {
    name: '到账原子交办', trigger: 'new_receipt', instructions: '核对该笔模拟到账',
  });
  const [job] = (await repo.dueAutomations(10)).jobs;
  const scheduler = new MistAutomationWorker(repo, { make: () => 'bma1_test', localActor: clerk, now: () => now });
  const actor = await scheduler.actor(job.authority);
  await scheduler.tick();
  db.workspaces.get(workspaceId)!.state.receipts.push({
    id: 'not-yet-admitted', code: 'SIM-ATOMIC', date: new Date(now).toISOString(), payer: '模拟付款方',
    amount: 10, remaining: 10, currency: 'CNY', ref: 'SIM-ATOMIC', state: 'unmatched',
  });
  const transact = db.$transaction.bind(db);
  let attempted = false;
  vi.spyOn(db, '$transaction').mockImplementation(run => transact(tx => {
    const update = tx.mistCommandReceipt.updateMany;
    tx.mistCommandReceipt.updateMany = (args: any) => {
      if (!attempted && args.where.inputHash === AUTOMATION_HASH) {
        attempted = true;
        throw new Error('automation history write failed');
      }
      return update(args);
    };
    return run(tx);
  }));
  await expect(repo.runAutomation(actor, workspaceId, saved.id, () => 'bma1_test', now)).rejects.toThrow('automation history write failed');
  expect(storedTasks()).toEqual([]);
  expect((await automationRecord(db, workspaceId, saved.id)).value).toMatchObject({ runs: [], seen: [], seenEventTimes: [] });
  expect((await repo.runAutomation(actor, workspaceId, saved.id, () => 'bma1_test', now)).fired).toBe(true);
  expect(storedTasks()).toHaveLength(1);
  expect((await automationRecord(db, workspaceId, saved.id)).value).toMatchObject({ seen: ['not-yet-admitted'], seenEventTimes: [now] });
});

async function firstRun() {
  const saved = await repo.saveAutomation(clerk(), workspaceId, undefined, { name: '每日汇总', trigger: 'daily', time: '00:00', instructions: '汇总待办' });
  const [job] = (await repo.dueAutomations(10)).jobs, actor = await worker.actor(job.authority);
  const first = await repo.runAutomation(actor, workspaceId, saved.id, () => 'bma1_test', now);
  expect(first.fired).toBe(true);
  return { id: saved.id, actor, taskId: first.taskId! };
}

it.each(['waiting_human', 'paused'] as const)('blocks behind %s until the predecessor expires', async state => {
  const { id, actor, taskId } = await firstRun(), next = now + DAY;
  const row = taskRow(taskId); expect(row).toBeTruthy();
  row.result[TASK_FIELD].state = state;
  expect((await repo.runAutomation(actor, workspaceId, id, () => 'bma1_test', next)).fired).toBe(false);
  const again = taskRow(taskId); again.result[TASK_FIELD].expiresAt = next - 1;
  expect((await repo.runAutomation(actor, workspaceId, id, () => 'bma1_test', next)).fired).toBe(true);
});

it('checks the predecessor again when the stored task snapshot changes after the scheduler probe', async () => {
  const { id, actor, taskId } = await firstRun(), next = now + DAY;
  taskRow(taskId)!.result[TASK_FIELD].expiresAt = next - 1;
  const intervened = afterScheduleRead(async () => {
    const task = taskRow(taskId)!.result[TASK_FIELD];
    task.expiresAt = next + 1;
    task.state = 'paused';
  });
  expect(await repo.runAutomation(actor, workspaceId, id, () => 'bma1_test', next)).toEqual({ fired: false });
  expect(intervened).toHaveBeenCalled();
  expect(storedTasks()).toHaveLength(1);
  expect((await repo.listAutomations(clerk(), workspaceId)).items[0].runs).toHaveLength(1);
});

it('keeps retrying through a short outage, then stops with a reason once failures persist', async () => {
  const saved = await repo.saveAutomation(clerk(), workspaceId, undefined, { name: '每日汇总', trigger: 'daily', time: '00:00', instructions: '汇总待办' });
  const [job] = (await repo.dueAutomations(10)).jobs, actor = await worker.actor(job.authority);
  const offline = () => { throw new Error('connection reset'); };
  for (let i = 0; i < 6; i++) await expect(repo.runAutomation(actor, workspaceId, saved.id, offline, now + i * 30_000)).rejects.toThrow();
  let [rule] = (await repo.listAutomations(clerk(), workspaceId)).items; expect(rule.enabled).toBe(true);
  await expect(repo.runAutomation(actor, workspaceId, saved.id, offline, now + 31 * 60_000)).rejects.toThrow();
  [rule] = (await repo.listAutomations(clerk(), workspaceId)).items;
  expect(rule.enabled).toBe(false); expect(rule.halted?.message).toMatch(/持续无法运行.*系统暂时无法创建任务/);
});
