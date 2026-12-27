import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtemp, readdir, rm, symlink, mkdir, writeFile } from 'node:fs/promises';
import { promises as fsPromises } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import sharp from 'sharp';
import { MistPrivateFiles, MIST_FILE_MAX_BYTES } from './files';
import { MistLocalDatabase } from './local';
import { MistRepository, assertJsonSafe, deepEqualJson, mistChangeKeys } from './repository';
import { MistApiError } from './errors';
import { taskRecord } from './agentTasks';
import { createMistState, applyMistCommand, mistCommandPermission } from '../shared/mistWorkspace';
import { SYSTEM_ROLE_IDS } from '../_shared/rolePermissionMatrix';
import { MemoryMistDatabase, requestReceiptCount, testActor, testAuthority, testContract } from './__tests__/support';
let root: string, db: MemoryMistDatabase, auth: ReturnType<typeof testAuthority>, repo: MistRepository;
beforeEach(async () => { root = await mkdtemp(path.join(tmpdir(), 'mist-repo-')); db = new MemoryMistDatabase(); auth = testAuthority(); repo = new MistRepository(db, testContract, new MistPrivateFiles(root), auth.authorize); });
afterEach(async () => { await rm(root, { recursive: true, force: true }); });
const command = (requestId: string, expectedRevision: number, cents = 5) => ({ requestId, expectedRevision, command: { type: 'money.add', payload: { cents } } });
describe('Mist transactional workspace', () => {
  it('archives without deleting records or original files, then restores the exact data',async()=>{const first=await repo.create(testActor(),{name:'Original',seed:'empty'});const upload=await repo.upload(testActor(),first.id,{requestId:'attach-original',expectedRevision:0},{bytes:Buffer.from('original bytes'),name:'original.txt',mimeType:'text/plain'});const file=upload.workspace.state.files[0];const second=await repo.create(testActor(),{name:'Other active',seed:'empty'});const result=await repo.changeArchive(testActor(),first.id,{requestId:'archive-first',expectedRevision:1},'archive');expect(result.workspace.id).toBe(second.id);expect((await repo.list(testActor())).map(row=>row.id)).not.toContain(first.id);expect((await repo.listArchived(testActor())).map(row=>row.id)).toContain(first.id);await expect(repo.get(testActor(),first.id)).rejects.toMatchObject({status:404});const restored=await repo.changeArchive(testActor(),first.id,{requestId:'restore-first',expectedRevision:2},'restore');expect(restored.workspace.id).toBe(first.id);expect(restored.workspace.state.files).toEqual(upload.workspace.state.files);expect((await repo.download(testActor(),first.id,file.id)).bytes).toEqual(Buffer.from('original bytes'));expect(restored.workspace.state.workspaceArchive).toBeUndefined();});
  it('atomically creates an empty continuation if the last active workspace is archived',async()=>{const first=await repo.create(testActor(),{name:'Only',seed:'demo'},true);const result=await repo.changeArchive(testActor(),first.id,{requestId:'archive-only',expectedRevision:0},'archive');expect(result.workspace.id).not.toBe(first.id);expect(result.workspace.state.money.cents).toBe(0);expect((await repo.create(testActor(),{name:'Default',seed:'demo'},true)).id).toBe(result.workspace.id);expect(db.workspaces.size).toBe(2);});
  it('reuses a named workspace and its empty archive continuation when no default slug exists',async()=>{
    const named=await repo.create(testActor(),{name:'Named only',slug:'named-only',seed:'empty'});
    const selected=await repo.create(testActor(),{name:'Default',seed:'demo'},true);
    expect(selected.id).toBe(named.id);expect(db.workspaces.size).toBe(1);
    const result=await repo.changeArchive(testActor(),named.id,{requestId:'archive-named',expectedRevision:0},'archive');
    const resumed=await repo.create(testActor(),{name:'Default',seed:'demo'},true);
    expect(resumed.id).toBe(result.workspace.id);expect(resumed.state.money.cents).toBe(0);
    expect(db.workspaces.size).toBe(2);expect([...db.workspaces.values()].some(row=>row.slug==='default')).toBe(false);
  });
  it('creates a blank first default workspace for organizational accounts even when demo is requested',async()=>{
    const first=await repo.create(testActor(),{name:'First default',seed:'demo'},true);
    expect(first.state.money.cents).toBe(0);expect(db.workspaces.size).toBe(1);
    expect([...db.workspaces.values()][0].slug).toBe('default');
  });
  it('replays lifecycle receipts once and refuses another owner or a stale revision',async()=>{const first=await repo.create(testActor(),{name:'One'});const command={requestId:'archive-once',expectedRevision:0};const result=await repo.changeArchive(testActor(),first.id,command,'archive');const replay=await repo.changeArchive(testActor(),first.id,command,'archive');expect(replay.replayed).toBe(true);expect(replay.receipt).toEqual(result.receipt);expect(db.workspaces.size).toBe(2);await expect(repo.changeArchive(testActor('other'),first.id,{requestId:'foreign-restore',expectedRevision:1},'restore')).rejects.toMatchObject({status:404});await expect(repo.changeArchive(testActor(),first.id,{requestId:'stale-restore',expectedRevision:0},'restore')).rejects.toMatchObject({code:'REVISION_CONFLICT'});expect(await repo.receipt(testActor(),first.id,command.requestId)).toEqual({...result.receipt,expectedRevision:0});});
  it('blocks archive with pending approvals and never exposes archived reviews',async()=>{const contract={...testContract,getMistReviewTasks:()=>[{id:'review-one',status:'pending',reviewerIds:['owner'],requiredPermission:'products:write'}] as any};const guarded=new MistRepository(db,contract,new MistPrivateFiles(root),auth.authorize);const first=await guarded.create(testActor(),{name:'Pending'});await expect(guarded.changeArchive(testActor(),first.id,{requestId:'blocked-archive',expectedRevision:0},'archive')).rejects.toMatchObject({code:'PENDING_REVIEWS'});expect((await guarded.get(testActor(),first.id)).state.workspaceArchive).toBeUndefined();db.workspaces.get(first.id).state.workspaceArchive={at:new Date().toISOString(),actorId:'owner'};expect(await guarded.listReviews(testActor())).toEqual([]);await expect(guarded.decideReview(testActor(),first.id,'review-one',{requestId:'blocked-decision',expectedRevision:0,decision:'approved',note:'not allowed'})).rejects.toMatchObject({status:404});});
  it('rolls back lifecycle metadata and continuation creation when its receipt cannot commit',async()=>{const first=await repo.create(testActor(),{name:'Atomic archive'},true);db.failReceipt=true;await expect(repo.changeArchive(testActor(),first.id,{requestId:'failed-archive',expectedRevision:0},'archive')).rejects.toThrow('transaction failed');db.failReceipt=false;expect(db.workspaces.size).toBe(1);expect((await repo.get(testActor(),first.id)).state.workspaceArchive).toBeUndefined();});
  it('commits one creation and its receipt for concurrent identical slugs', async () => {
    const input = { name: 'Recoverable', slug: 'same-create', seed: 'empty' as const };
    const result = await Promise.all(Array.from({ length: 4 }, () => repo.create(testActor(), input)));
    expect(new Set(result.map(item => item.id)).size).toBe(1); expect(db.workspaces.size).toBe(1); expect(db.receipts.size).toBe(1);
    expect(result.every(item => item.revision === 0 && item.state.money.cents === 0)).toBe(true);
    expect(await repo.receipt(testActor(), result[0].id, 'create:same-create')).toEqual({ requestId: 'create:same-create', expectedRevision: 0, revision: 0, result: { workspaceId: result[0].id } });
  });
  it('rejects altered creation input while allowing the same key for another owner', async () => {
    const input = { name: 'Original', slug: 'identity', seed: 'empty' as const };
    const original = await repo.create(testActor(), input);
    await expect(repo.create(testActor(), { ...input, name: 'Changed' })).rejects.toMatchObject({ code: 'REQUEST_CONFLICT', status: 409 });
    await expect(repo.create(testActor(), { ...input, seed: 'demo' })).rejects.toMatchObject({ code: 'REQUEST_CONFLICT', status: 409 });
    const other = await repo.create(testActor('other'), { ...input, name: 'Other owner' });
    expect(other.id).not.toBe(original.id); expect(db.workspaces.size).toBe(2); expect(db.receipts.size).toBe(2);
  });
  it('replays the original creation after subsequent workspace edits without resetting its state', async () => {
    const input = { name: 'Created once', slug: 'edited-after-create', seed: 'empty' as const };
    const original = await repo.create(testActor(), input); await repo.execute(testActor(), original.id, command('later-edit', 0, 125));
    const replay = await repo.create(testActor(), input);
    expect(replay.id).toBe(original.id); expect(replay.revision).toBe(1); expect(replay.state.money.cents).toBe(125);
    expect((await repo.receipt(testActor(), original.id, 'create:edited-after-create')).revision).toBe(0);
  });
  it('rolls back a creation if its receipt cannot persist or authorization changes before commit', async () => {
    db.failReceipt = true;
    await expect(repo.create(testActor(), { name: 'Atomic', slug: 'atomic' })).rejects.toThrow('transaction failed');
    expect(db.workspaces.size).toBe(0); expect(db.receipts.size).toBe(0); db.failReceipt = false;
    const contract = { ...testContract, createMistState: (...args: Parameters<typeof testContract.createMistState>) => { const value = testContract.createMistState(...args); auth.users.get('owner')!.active = false; return value; } };
    const guarded = new MistRepository(db, contract, new MistPrivateFiles(root), auth.authorize);
    await expect(guarded.create(testActor(), { name: 'Revoked', slug: 'revoked-create' })).rejects.toMatchObject({ status: 401 });
    expect(db.workspaces.size).toBe(0); expect(db.receipts.size).toBe(0);
  });
  it.each(['P2002', 'P2034'])('resolves a competing committed creation after %s', async code => {
    let conflict = true;
    const concurrent = { $transaction: async (run: (tx: any) => Promise<any>) => { const result = await db.$transaction(run); if (conflict) { conflict = false; throw Object.assign(new Error('competing transaction'), { code }); } return result; } };
    const guarded = new MistRepository(concurrent, testContract, new MistPrivateFiles(root), auth.authorize);
    const result = await guarded.create(testActor(), { name: 'Winner', slug: 'winner', seed: 'empty' });
    expect(result.id).toBe([...db.workspaces.keys()][0]); expect(db.workspaces.size).toBe(1); expect(db.receipts.size).toBe(1);
  });
  it('keeps default creation independent of named creation receipts', async () => {
    const a = await repo.create(testActor(), { name: 'Default', seed: 'empty' }, true);
    const again = await repo.create(testActor(), { name: 'Changed default name', seed: 'demo' }, true);
    expect(again.id).toBe(a.id); expect(again.name).toBe('Default'); expect(db.receipts.size).toBe(0);
  });
  it('can retrieve the creation receipt for the full supported slug length', async () => {
    const slug = 's'.repeat(120), created = await repo.create(testActor(), { name: 'Long key', slug });
    expect((await repo.receipt(testActor(), created.id, 'create:' + slug)).result.workspaceId).toBe(created.id);
  });
  it('opens the company workspace an organizational member was granted instead of creating a personal blank one', async () => {
    const company = await repo.create(testActor(), { name: 'Company', seed: 'empty' });
    const row = db.workspaces.get(company.id)!; row.state.memberIds = ['other']; row.state.members = [{ userId: 'other', name: 'other', addedBy: 'owner', addedByName: 'owner', addedAt: '2026-10-18T08:00:00Z' }];
    const landed = await repo.create(testActor('other'), { name: 'Mist 公司', seed: 'demo' }, true);
    expect(landed.id).toBe(company.id);
    expect((await repo.list(testActor('other'))).map(item => item.id)).toEqual([company.id]);
  });
  // 公司会话的进入规则（一家公司一个业务库）见 companyLibrary.test.ts。
  it('creates one default per owner and isolates read/write/receipt access', async () => {
    const actor = testActor(), a = await repo.create(actor, { name: 'One' }, true), again = await repo.create(actor, { name: 'One' }, true);
    expect(again.id).toBe(a.id); expect(await repo.list(testActor('other'))).toEqual([]);
    await expect(repo.get(testActor('other'), a.id)).rejects.toMatchObject({ status: 404 });
    await expect(repo.execute(testActor('other'), a.id, command('foreign', 0))).rejects.toMatchObject({ status: 403 });
    await expect(repo.receipt(testActor('other'), a.id, 'foreign')).rejects.toMatchObject({ status: 404 });
  });
  it('rechecks live account and grants, including credential permission ceiling', async () => {
    const a = await repo.create(testActor(), { name: 'One' }); auth.users.get('owner')!.active = false;
    await expect(repo.get(testActor(), a.id)).rejects.toMatchObject({ status: 401 }); auth.users.get('owner')!.active = true;
    auth.users.get('owner')!.permissions = ['products:write'];
    await expect(repo.execute(testActor(), a.id, command('revoked', 0))).rejects.toMatchObject({ status: 403 });
    auth.users.get('owner')!.permissions.push('finance:write');
    await expect(repo.execute({ ...testActor(), permissionCeiling: ['products:write'] }, a.id, command('ceiling', 0))).rejects.toMatchObject({ status: 403 });
    expect((await repo.get(testActor(), a.id)).revision).toBe(0);
  });
  it('commits the exact amount and receipt once, replays identical input, rejects request reuse and stale revisions', async () => {
    const a = await repo.create(testActor(), { name: 'One', seed: 'empty' });
    const first = await repo.execute(testActor(), a.id, command('one', 0, 125));
    expect(first.workspace.state.money.cents).toBe(125); expect(first.receipt.revision).toBe(1);
    const replay = await repo.execute(testActor(), a.id, command('one', 0, 125)); expect(replay.replayed).toBe(true);
    expect(replay.workspace.state.money.cents).toBe(125); expect(await repo.receipt(testActor(), a.id, 'one')).toEqual(first.receipt);
    await expect(repo.execute(testActor(), a.id, command('one', 0, 126))).rejects.toMatchObject({ code: 'REQUEST_CONFLICT' });
    await expect(repo.execute(testActor(), a.id, command('two', 0))).rejects.toMatchObject({ code: 'REVISION_CONFLICT' });
  });
  it('serializes two commands from the same revision so only one can change the balance', async () => {
    const a = await repo.create(testActor(), { name: 'One', seed: 'empty' });
    const results = await Promise.allSettled([repo.execute(testActor(), a.id, command('a', 0, 1)), repo.execute(testActor(), a.id, command('b', 0, 2))]);
    expect(results.filter(result => result.status === 'fulfilled')).toHaveLength(1); expect((await repo.get(testActor(), a.id)).revision).toBe(1); expect(requestReceiptCount(db)).toBe(2);
  });
  it('rolls back both state and receipt if the account loses authorization before commit', async () => {
    const contract = { ...testContract, applyMistCommand: (...args: Parameters<typeof testContract.applyMistCommand>) => {
      const result = testContract.applyMistCommand(...args); auth.users.get('owner')!.active = false; return result;
    } };
    const guarded = new MistRepository(db, contract, new MistPrivateFiles(root), auth.authorize);
    const a = await guarded.create(testActor(), { name: 'One', seed: 'empty' });
    await expect(guarded.execute(testActor(), a.id, command('revoked-during-transaction', 0, 100))).rejects.toMatchObject({ status: 401 });
    auth.users.get('owner')!.active = true;
    expect((await guarded.get(testActor(), a.id)).state.money.cents).toBe(0); expect(db.receipts.size).toBe(1);
  });
  it('rolls back amount/state when receipt persistence fails', async () => {
    const a = await repo.create(testActor(), { name: 'One', seed: 'empty' }); db.failReceipt = true;
    await expect(repo.execute(testActor(), a.id, command('fail', 0, 100))).rejects.toThrow('transaction failed');
    expect((await repo.get(testActor(), a.id)).state.money.cents).toBe(0); expect(db.receipts.size).toBe(1);
  });
  it('rejects unknown commands and forged file registration without writes', async () => {
    const a = await repo.create(testActor(), { name: 'One' });
    await expect(repo.execute(testActor(), a.id, { requestId: 'unknown', expectedRevision: 0, command: { type: 'anything', payload: {} } })).rejects.toMatchObject({ code: 'VALIDATION' });
    await expect(repo.execute(testActor(), a.id, { requestId: 'fake-file', expectedRevision: 0, command: { type: 'files.add', payload: { file: { name: 'not-uploaded.pdf' } } } })).rejects.toMatchObject({ code: 'INVALID_COMMAND' });
    expect((await repo.get(testActor(), a.id)).revision).toBe(0);
  });
  it('stores real bytes, replays uploads without duplicate files and cleans confirmed rollback blobs', async () => {
    const a = await repo.create(testActor(), { name: 'One' }); const bytes = Buffer.from('%PDF-real-payload');
    const result = await repo.upload(testActor(), a.id, { requestId: 'file', expectedRevision: 0 }, { bytes, name: '../spec.pdf', mimeType: 'application/pdf' });
    const file = result.workspace.state.files[0]; expect(file.name).toBe('spec.pdf'); expect((await repo.download(testActor(), a.id, file.id)).bytes).toEqual(bytes);
    expect((await repo.upload(testActor(), a.id, { requestId: 'file', expectedRevision: 0 }, { bytes, name: '../spec.pdf', mimeType: 'application/pdf' })).replayed).toBe(true);
    expect(await readdir(path.join(root, a.id))).toHaveLength(1);
    await expect(repo.upload(testActor(), a.id, { requestId: 'file', expectedRevision: 0 }, { bytes: Buffer.from('different'), name: 'spec.pdf', mimeType: 'application/pdf' })).rejects.toMatchObject({ code: 'REQUEST_CONFLICT' });
    db.failReceipt = true;
    await expect(repo.upload(testActor(), a.id, { requestId: 'broken', expectedRevision: 1 }, { bytes, name: 'second.pdf', mimeType: 'application/pdf' })).rejects.toThrow();
    expect(await readdir(path.join(root, a.id))).toHaveLength(1);
  });
  it('lets any business writer upload a plain attachment, but not an account without business write scopes', async () => {
    const a = await repo.create(testActor(), { name: 'One', seed: 'empty' }); const bytes = Buffer.from('%PDF-ci'), clerk = { ...testActor(), roles: [] };
    auth.users.set('owner', { active: true, permissions: ['shipments:write'] });
    const result = await repo.upload(clerk, a.id, { requestId: 'ci', expectedRevision: 0 }, { bytes, name: 'ci.pdf', mimeType: 'application/pdf' });
    expect(result.workspace.state.files).toHaveLength(1);
    auth.users.set('owner', { active: true, permissions: [] });
    await expect(repo.upload(clerk, a.id, { requestId: 'none', expectedRevision: 1 }, { bytes, name: 'x.pdf', mimeType: 'application/pdf' })).rejects.toMatchObject({ status: 403 });
  });
  it('accepts actual attachments above the old 20MiB limit up to the new 50MiB contract', async () => {
    expect(MIST_FILE_MAX_BYTES).toBe(50 * 1024 * 1024);
    const files = new MistPrivateFiles(root), workspaceId = randomUUID();
    const bytes = Buffer.alloc(21 * 1024 * 1024, 9);
    const file = await files.write(workspaceId, { bytes, name: 'large.dat', mimeType: 'application/octet-stream' }, new Date().toISOString());
    expect(file.size).toBe(bytes.length); expect((await files.read(workspaceId, file)).equals(bytes)).toBe(true);
  });
  it('persists normal previews, queues the AI cutout only on request and removes every derivative and pending job with the original', async () => {
    const queue=path.join(root,'cutout-queue'),files = new MistPrivateFiles(root,queue), workspaceId = randomUUID();
    const bytes = await sharp({ create: { width: 1200, height: 800, channels: 3, background: '#778899' } }).png().toBuffer();
    const file = await files.write(workspaceId, { bytes, name: 'fabric.png', mimeType: 'image/png' }, new Date().toISOString());
    expect(await readdir(path.join(root, workspaceId))).toEqual(expect.arrayContaining([file.id, `${file.id}.preview-thumb.webp`, `${file.id}.preview-display.webp`]));
    await expect(readdir(queue)).rejects.toMatchObject({code:'ENOENT'});expect((await files.readPreview(workspaceId,file,'cutout-display')).length).toBeLessThan(bytes.length);
    expect(await readdir(queue)).toEqual([`${workspaceId}.${file.id}.json`]);
    await files.remove(workspaceId, file); expect(await readdir(path.join(root, workspaceId))).toEqual([]);expect(await readdir(queue)).toEqual([]);
  });
  it('blocks oversized bytes, traversal storage keys and symlink escape', async () => {
    const files = new MistPrivateFiles(root), id = randomUUID();
    await expect(files.write('../escape', { bytes: Buffer.from('x'), name: 'x', mimeType: 'text/plain' }, new Date().toISOString())).rejects.toMatchObject({ code: 'INVALID_FILE_PATH' });
    await expect(files.write(id, { bytes: Buffer.alloc(50 * 1024 * 1024 + 1), name: 'x', mimeType: 'text/plain' }, new Date().toISOString())).rejects.toMatchObject({ code: 'INVALID_FILE' });
    await expect(files.read(id, { id: randomUUID(), name: 'x', size: 1, mimeType: 'text/plain', createdAt: '', storageKey: '../x' })).rejects.toMatchObject({ code: 'INVALID_FILE_PATH' });
    const outside = path.join(root, 'outside'); await mkdir(outside); await symlink(outside, path.join(root, id));
    await expect(files.write(id, { bytes: Buffer.from('x'), name: 'x', mimeType: 'text/plain' }, '')).rejects.toMatchObject({ code: 'INVALID_FILE_PATH' });
  });
  it('returns 404 instead of a 422 precondition oracle when a scoped actor tries to issue a cross-group consolidated shipment draft document (P1-2)', async () => {
    const companyId = '22222222-2222-4222-8222-222222222222';
    const fullRepo = new MistRepository(db, { createMistState, applyMistCommand, mistCommandPermission }, new MistPrivateFiles(root), auth.authorize);
    const salesActor: any = {
      userId: 'sales-a', displayName: '业务甲', roles: [], roleIds: [`${SYSTEM_ROLE_IDS.SALES}@${companyId}`],
      departmentIds: [], companyId, authorizationLoaded: true,
    };
    auth.users.set('sales-a', { active: true, permissions: ['orders:read', 'shipments:read', 'customs:read', 'customs:write'] });
    db.companyMembers.push(
      { companyId, userId: 'sales-a', status: 'active' },
      { companyId, userId: 'sales-b', status: 'active' },
    );
    const state = createMistState({ id: () => 'seed', now: '2026-10-14T00:00:00Z', actorName: '测试' }, 'empty');
    state.memberIds = ['sales-a', 'sales-b'];
    state.orders = [
      { id: 'o-a', code: 'SO-A', customerId: 'c1', customer: '客户', ownerId: 'sales-a', owner: '业务甲', type: 'garment' } as any,
      { id: 'o-b', code: 'SO-B', customerId: 'c1', customer: '客户', ownerId: 'sales-b', owner: '业务乙', type: 'garment' } as any,
    ];
    state.orderLines = [
      { id: 'l-a', orderId: 'o-a', style: 'S1', name: 'A', qty: 10, unit: '件', price: 10, made: 0, qc: '' } as any,
      { id: 'l-b', orderId: 'o-b', style: 'S2', name: 'B', qty: 10, unit: '件', price: 10, made: 0, qc: '' } as any,
    ];
    state.fulfillment.shipments = [{
      id: 'ship-cross', code: 'SH-CROSS', customerId: 'c1', customer: '客户', state: 'draft',
      lines: [
        { orderId: 'o-a', lineId: 'l-a', productionId: 'p-a', quantity: 10 },
        { orderId: 'o-b', lineId: 'l-b', productionId: 'p-b', quantity: 10 },
      ],
    } as any];
    // 草稿单据带有 generated 记录：若跳过可见性检查会触发 generatedDocumentIssueProblem 返回 422 存在性 Oracle
    state.fulfillment.documents = [{
      id: 'doc-cross-ci', shipmentId: 'ship-cross', orderId: 'o-a', type: 'CI', number: 'CI-CROSS-1',
      status: 'draft', fileIds: ['f-gen'], generated: [{ fileId: 'f-gen', kind: 'CI', snapshot: { kind: 'CI' } }],
    } as any];
    const wsId = randomUUID();
    db.workspaces.set(wsId, { id: wsId, ownerId: 'owner', companyId, slug: 'company', name: '测试公司', revision: 0, state });

    // 确认该草稿单据在读投影中对跨组业务甲不可见，且直接签发返回 404 NOT_FOUND 而非 422
    expect((await fullRepo.get(salesActor, wsId)).state.fulfillment.documents).toEqual([]);
    await expect(fullRepo.execute(salesActor, wsId, {
      requestId: 'probe-cross-doc',
      expectedRevision: 0,
      command: { type: 'fulfillment.documents.issue', payload: { id: 'doc-cross-ci' } } as any,
    })).rejects.toMatchObject({ status: 404, code: 'NOT_FOUND' });
  });
});

describe('Wave 14 Track B: 后端热路径优化语义等价与安全回归', () => {
  it('assertJsonSafe 允许合法 JSON、32 层嵌套与非循环共享引用，拒绝 >32 层/NaN/Infinity/bigint/symbol/循环引用', () => {
    // 合法 JSON 与忽略 undefined 对象字段
    expect(() => assertJsonSafe({ ok: true, count: 0, negZero: -0, text: 'a', list: [1, null, 'b'], skipped: undefined })).not.toThrow();

    // 共享非循环引用 (DAG) 合法
    const shared = { id: 's1', tags: ['a', 'b'] };
    expect(() => assertJsonSafe({ left: shared, right: shared, items: [shared, shared] })).not.toThrow();

    // 恰好 32 层合法，33 层拒绝
    let depth32: any = 1;
    for (let i = 0; i < 32; i++) depth32 = { n: depth32 };
    expect(() => assertJsonSafe(depth32)).not.toThrow();
    const depth33 = { n: depth32 };
    expect(() => assertJsonSafe(depth33)).toThrowError(/嵌套层级过深/);

    // 非法原始值与非纯对象
    for (const bad of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, BigInt(1), Symbol('x'), new Date(), () => 1, [undefined]]) {
      expect(() => assertJsonSafe({ v: bad })).toThrowError(/有效JSON/);
    }

    // 循环引用（对象自引用、互引用、数组自引用）
    const selfObj: any = { name: 'loop' };
    selfObj.self = selfObj;
    expect(() => assertJsonSafe(selfObj)).toThrowError(/有效JSON/);

    const a: any = {};
    const b: any = { a };
    a.b = b;
    expect(() => assertJsonSafe(a)).toThrowError(/有效JSON/);

    const selfArr: any[] = [];
    selfArr.push(selfArr);
    expect(() => assertJsonSafe(selfArr)).toThrowError(/有效JSON/);
  });

  it('deepEqualJson 与 mistChangeKeys 键序无关、忽略 undefined、精准检出嵌套变更', () => {
    expect(deepEqualJson(
      { a: 1, b: { y: 2, x: [3, -0, null], extra: undefined } },
      { b: { x: [3, 0, null], y: 2 }, a: 1 },
    )).toBe(true);
    expect(deepEqualJson({ a: 1, b: 2 }, { a: 1, b: 3 })).toBe(false);
    expect(deepEqualJson({ a: 1 }, { a: 1, b: 2 })).toBe(false);
    expect(deepEqualJson({ a: 1, b: 2 }, { a: 1 })).toBe(false);
    expect(deepEqualJson([1, 2], [1, 2, 3])).toBe(false);
    expect(deepEqualJson({ a: null }, { a: {} })).toBe(false);

    // mistChangeKeys 对仅键序不同或含 undefined 键的未改记录不误报变更，精准检出被修改记录
    const before = {
      events: [
        { id: 'e1', at: '2026-10-01', text: '旧事件', meta: { a: 1, b: 2 } },
        { id: 'e2', at: '2026-10-02', text: '待改事件', meta: { k: 'old' } },
      ],
    };
    const after = {
      events: [
        { meta: { b: 2, a: 1, unused: undefined }, text: '旧事件', at: '2026-10-01', id: 'e1' },
        { id: 'e2', at: '2026-10-02', text: '已改事件', meta: { k: 'old' } },
      ],
    };
    expect(mistChangeKeys(before, after)).toEqual([['k:events', 'i:e2']]);
  });

  it('preparedView 跳过 own() 已完成的重复文件隐私扫描，写入新行后仍完整重扫', async () => {
    const files = new MistPrivateFiles(root);
    const fullContract = { createMistState, applyMistCommand, mistCommandPermission };
    const fullRepo = new MistRepository(db, fullContract, files, auth.authorize);
    const now = '2026-10-15T04:00:00Z';
    const owner = testActor('owner');
    auth.users.get('owner')!.permissions = ['products:read', 'products:write', 'invoices:read', 'vouchers:read', 'relations:read', 'relations:write'];
    const created = await fullRepo.create(owner, { name: '隐私去重测试', seed: 'empty' });
    const bytes = Buffer.from('VAT-SPECIAL-ORIGINAL-CONTENT-10123.89');
    const orig = await files.write(created.id, { bytes, name: 'vat.txt', mimeType: 'text/plain' }, now);
    const plain = await files.write(created.id, { bytes: Buffer.alloc(bytes.length, 66), name: 'normal.txt', mimeType: 'text/plain' }, now);
    const ws = db.workspaces.get(created.id).state;
    ws.customers = [{ id: 'c-priv', name: '隐私测试客户', ownerId: 'owner' }];
    ws.files = [orig, plain];
    ws.payables.bills = [{
      id: 'bill-1', code: 'AP-1', supplierId: 's1', supplier: '供应商', invoiceType: 'vat-special',
      invoiceNo: 'VAT-1', invoiceDate: '2026-10-15', currency: 'CNY', amount: 1130, taxAmount: 130, taxRate: '13%',
      lines: [], terms: [], due: '2026-11-15', dueBasis: 'Contract', fileIds: [orig.id], note: '', state: 'open', registeredAt: now, registeredBy: '财务',
    }];

    const digestSpy = vi.spyOn(files, 'digest');
    await fullRepo.get(owner, created.id);
    // 2 个同体积文件：own() 扫描一次 (2 次 digest)，preparedView() 命中 ROW_FILE_PRIVACY 缓存不再重复扫描 (原为 4 次)
    expect(digestSpy).toHaveBeenCalledTimes(2);

    digestSpy.mockClear();
    // 写入产生全新 saved 行：own() 扫 row (2 次) + preparedView(saved) 扫 saved (2 次)，保证写后新行安全重扫
    await fullRepo.execute(owner, created.id, {
      requestId: 'add-contact-after-privacy',
      expectedRevision: 0,
      command: { type: 'contact.save', payload: { customerId: 'c-priv', name: '新联系人', role: '采购', email: '', phone: '' } } as any,
    });
    expect(digestSpy).toHaveBeenCalledTimes(4);
  });

  it('executeInternal 单事务只读投影懒缓存消除重复 accessView 且保持并发合并与写后新视图一致', async () => {
    const files = new MistPrivateFiles(root);
    const fullContract = { createMistState, applyMistCommand, mistCommandPermission };
    const fullRepo = new MistRepository(db, fullContract, files, auth.authorize);
    const owner = testActor('owner');
    const other = testActor('other');
    const perms = ['relations:read', 'relations:write', 'products:read', 'products:write'];
    auth.users.get('owner')!.permissions = perms;
    auth.users.get('other')!.permissions = perms;

    const created = await fullRepo.create(owner, { name: '读投影缓存测试', seed: 'empty' });
    const state = db.workspaces.get(created.id).state;
    state.memberIds = ['other'];
    state.notifications = [
      { id: 'n-owner', recipientIds: ['owner'], title: '给 owner 的提醒', text: '提醒1', at: '2026-10-15T04:00:00Z' },
      { id: 'n-other', recipientIds: ['other'], title: '给 other 的提醒', text: '提醒2', at: '2026-10-15T04:00:00Z' },
    ];

    const accessViewSpy = vi.spyOn(fullRepo as any, 'accessView');
    // notification.read 会经过附件可见校验 + MEMBER_PERSONAL_COMMANDS 校验（原跑 2 次写前投影），加写后 preparedView(saved) 1 次
    const first = await fullRepo.execute(owner, created.id, {
      requestId: 'read-owner-notif',
      expectedRevision: 0,
      command: { type: 'notification.read', payload: { id: 'n-owner' } } as any,
    });
    // 写前复用缓存仅 1 次 + 写后 saved 新行投影 1 次 = 2 次（非原来的 3 次）
    expect(accessViewSpy).toHaveBeenCalledTimes(2);
    expect(first.receipt.revision).toBe(1);
    expect(first.workspace.state.notifications.find((n: any) => n.id === 'n-owner')?.readAt).toBeTruthy();

    // 并发：other 基于旧版本 expectedRevision=0 标记自己的通知，自动合并成功且缓存不跨事务/不污染结果
    accessViewSpy.mockClear();
    const second = await fullRepo.execute(other, created.id, {
      requestId: 'read-other-notif',
      expectedRevision: 0,
      command: { type: 'notification.read', payload: { id: 'n-other' } } as any,
    });
    expect(accessViewSpy).toHaveBeenCalledTimes(2);
    expect(second.receipt.revision).toBe(2);
    expect(db.workspaces.get(created.id).state.notifications.find((n: any) => n.id === 'n-owner')?.readBy?.owner).toBeTruthy();
    expect(db.workspaces.get(created.id).state.notifications.find((n: any) => n.id === 'n-other')?.readBy?.other).toBeTruthy();
  });
});

describe('Wave 23 Track 1: getAgentTask 轻量读取与权限等价性 + 种子缓存与 fsync 门禁', () => {
  const makeServiceCred = (wid: string, id: string, secret: string) => `bms1_${wid}_${id}_${secret}`;

  it('无来源/无提议/非条件等待任务跳过全库 projectState 与 JSONB 投影，同时严格等价执行跨租户/角色/上限/范围/凭据版本隔离', async () => {
    const companyA = randomUUID(), companyB = randomUUID();
    const files = new MistPrivateFiles(root);
    const fullContract = { createMistState, applyMistCommand, mistCommandPermission };
    const fullRepo = new MistRepository(db, fullContract, files, auth.authorize, () => new Date('2026-12-12T04:00:00Z'));
    fullRepo.setPlatformTaskRuntime(() => true);

    const salesPerms = ['ai:chat', 'orders:read', 'relations:read'];
    const adminPerms = ['ai:chat', 'orders:read', 'relations:read', 'users:write'];
    auth.users.set('sales-a', { active: true, permissions: [...salesPerms] });
    auth.users.set('admin-a', { active: true, permissions: [...adminPerms] });
    auth.users.set('other-a', { active: true, permissions: [...salesPerms] });
    auth.users.set('sales-b', { active: true, permissions: [...salesPerms] });
    for (const userId of ['sales-a', 'admin-a', 'other-a']) db.companyMembers.push({ companyId: companyA, userId, status: 'active' });
    db.companyMembers.push({ companyId: companyB, userId: 'sales-b', status: 'active' });

    const salesA: any = { userId: 'sales-a', displayName: '业务甲', companyId: companyA, roles: [], roleIds: [SYSTEM_ROLE_IDS.SALES], departmentIds: [], permissions: [...salesPerms], authorizationLoaded: true, credentialVersion: 'cv-1' };
    const adminA: any = { userId: 'admin-a', displayName: '主管甲', companyId: companyA, roles: ['owner'], roleIds: [SYSTEM_ROLE_IDS.ADMIN], departmentIds: [], permissions: [...adminPerms], globalBusinessScope: true, authorizationLoaded: true, credentialVersion: 'cv-1' };
    const otherA: any = { userId: 'other-a', displayName: '同事乙', companyId: companyA, roles: [], roleIds: [SYSTEM_ROLE_IDS.SALES], departmentIds: [], permissions: [...salesPerms], authorizationLoaded: true, credentialVersion: 'cv-1' };
    const salesB: any = { userId: 'sales-b', displayName: '他司甲', companyId: companyB, roles: [], roleIds: [SYSTEM_ROLE_IDS.SALES], departmentIds: [], permissions: [...salesPerms], authorizationLoaded: true, credentialVersion: 'cv-1' };

    const ws = await fullRepo.create(adminA, { name: '公司A', seed: 'empty' }, true);
    const salesTask = await fullRepo.assignPersonalAgentTask(salesA, ws.id, { requestId: randomUUID(), name: '轻量查询', instructions: '帮我总结今日待办' }, makeServiceCred);
    const adminTask = await fullRepo.assignPersonalAgentTask(adminA, ws.id, { requestId: randomUUID(), name: '全公司轻量', instructions: '汇总公司状态' }, makeServiceCred);

    const accessViewSpy = vi.spyOn(fullRepo as any, 'accessView');
    const prepareFileSpy = vi.spyOn(fullRepo as any, 'prepareFileAccess');

    // 1. 全公司角色 + 受限业务员轻量读取均完全跳过 accessView(projectState) 与 prepareFileAccess
    const readAdmin = await fullRepo.getAgentTask(adminA, ws.id, adminTask.id);
    expect(readAdmin).toMatchObject({ id: adminTask.id, state: 'queued', instructions: '汇总公司状态' });
    const readSales = await fullRepo.getAgentTask(salesA, ws.id, salesTask.id);
    expect(readSales).toMatchObject({ id: salesTask.id, state: 'queued', instructions: '帮我总结今日待办' });
    expect(accessViewSpy).not.toHaveBeenCalled();
    expect(prepareFileSpy).not.toHaveBeenCalled();

    // 2. 跨租户 / 同司非本人 / 非法工作区 UUID 严格 404 / 400
    await expect(fullRepo.getAgentTask(salesB, ws.id, salesTask.id)).rejects.toMatchObject({ status: 404 });
    await expect(fullRepo.getAgentTask(otherA, ws.id, salesTask.id)).rejects.toMatchObject({ status: 404 });
    await expect(fullRepo.getAgentTask(adminA, ws.id, salesTask.id)).rejects.toMatchObject({ status: 404 });
    await expect(fullRepo.getAgentTask(salesA, 'not-a-uuid', salesTask.id)).rejects.toMatchObject({ status: 400 });

    // 3. 权限收缩（吊销 orders:read，低于 task.ceiling）→ 等价折叠为 access_changed / contentRestricted
    auth.users.get('sales-a')!.permissions = ['ai:chat'];
    const revokedPerm = await fullRepo.getAgentTask(salesA, ws.id, salesTask.id);
    expect(revokedPerm).toMatchObject({ id: salesTask.id, state: 'access_changed', contentRestricted: true, instructions: '', result: '' });
    expect(accessViewSpy).not.toHaveBeenCalled();
    auth.users.get('sales-a')!.permissions = [...salesPerms];

    // 4. 安全凭据版本变更（如重置密码后旧会话）→ 等价折叠为 access_changed / contentRestricted
    const changedCred = await fullRepo.getAgentTask({ ...salesA, credentialVersion: 'cv-2' }, ws.id, salesTask.id);
    expect(changedCred).toMatchObject({ id: salesTask.id, state: 'access_changed', contentRestricted: true, instructions: '', result: '' });
    expect(accessViewSpy).not.toHaveBeenCalled();

    // 5. 受限业务员数据范围变化（加入新小组改变 taskScopeHash）→ 仍检出并折叠为 access_changed
    db.teams.push({ id: 'team-1', name: '一组', companyId: companyA });
    db.teamMembers.push({ teamId: 'team-1', userId: 'sales-a', leftAt: null });
    const scopeChanged = await fullRepo.getAgentTask(salesA, ws.id, salesTask.id);
    expect(scopeChanged).toMatchObject({ id: salesTask.id, state: 'access_changed', contentRestricted: true, instructions: '', result: '' });
    expect(accessViewSpy).not.toHaveBeenCalled();

    // 6. 非公司空间移入回收站或移除成员 → 轻量路径同样 404 拒绝
    const localOwner = testActor('local-owner');
    const localMember = testActor('local-member');
    auth.users.set('local-owner', { active: true, permissions: ['ai:chat', 'orders:read'] });
    auth.users.set('local-member', { active: true, permissions: ['ai:chat', 'orders:read'] });
    const localWs = await fullRepo.create(localOwner, { name: '本机空间', seed: 'empty' });
    db.workspaces.get(localWs.id).state.memberIds = ['local-member'];
    const localTask = await fullRepo.assignPersonalAgentTask(localMember, localWs.id, { requestId: randomUUID(), name: '本机轻量', instructions: '本机待办' }, makeServiceCred);
    expect(await fullRepo.getAgentTask(localMember, localWs.id, localTask.id)).toMatchObject({ id: localTask.id, state: 'queued', instructions: '本机待办' });
    db.workspaces.get(localWs.id).state.memberIds = [];
    await expect(fullRepo.getAgentTask(localMember, localWs.id, localTask.id)).rejects.toMatchObject({ status: 404 });
    db.workspaces.get(localWs.id).state.memberIds = ['local-member'];
    db.workspaces.get(localWs.id).state.workspaceArchive = { at: '2026-12-12T04:05:00Z', actorId: 'local-owner' };
    await expect(fullRepo.getAgentTask(localMember, localWs.id, localTask.id)).rejects.toMatchObject({ status: 404 });
  });

  it('含业务来源（intentRefs/sources）或提议的任务仍完整走 projectState 权限裁剪，且不因工作区存在其他提议重复投影', async () => {
    const files = new MistPrivateFiles(root);
    const fullContract = { createMistState, applyMistCommand, mistCommandPermission };
    const fullRepo = new MistRepository(db, fullContract, files, auth.authorize, () => new Date('2026-12-12T04:00:00Z'));
    fullRepo.setPlatformTaskRuntime(() => true);

    const owner = testActor('owner');
    auth.users.get('owner')!.permissions = ['ai:chat', 'orders:read', 'orders:write', 'relations:read', 'products:read'];
    const ws = await fullRepo.create(owner, { name: '来源裁剪测试', seed: 'empty' });
    const state = db.workspaces.get(ws.id).state;
    state.orders = [{ id: 'ord-1', code: 'SO-1', customer: 'C1', customerId: 'c1', ownerId: 'owner', state: '执行中', currency: 'USD', amount: 100, qty: 10, lines: 1, checklist: [] }];
    state.agentProposals = [{ id: 'prop-other', ownerId: 'owner', owner: 'owner', createdAt: '2026-12-12T04:00:00Z', state: 'pending', taskId: randomUUID(), command: { type: 'calendar.save', payload: {} }, summary: ['无关提议'] }];

    const sourced = await fullRepo.assignPersonalAgentTask(owner, ws.id, {
      requestId: randomUUID(), name: '核对订单', instructions: '核对 SO-1', intentRefs: [{ kind: 'orders', id: 'ord-1' }],
    }, makeServiceCred);

    const accessViewSpy = vi.spyOn(fullRepo as any, 'accessView');
    const readable = await fullRepo.getAgentTask(owner, ws.id, sourced.id);
    expect(readable).toMatchObject({ id: sourced.id, state: 'queued', instructions: '核对 SO-1', intentRefs: [{ kind: 'orders', id: 'ord-1' }] });
    // 跳过无关 prepareTaskProposalAccess 的额外投影，仅做 1 次精准 projectState
    expect(accessViewSpy).toHaveBeenCalledTimes(1);

    // 撤回来源订单后，完整裁剪立即检出并隐藏任务内容
    accessViewSpy.mockClear();
    db.workspaces.get(ws.id).state.orders = [];
    const masked = await fullRepo.getAgentTask(owner, ws.id, sourced.id);
    expect(masked).toMatchObject({ id: sourced.id, state: 'access_changed', contentRestricted: true, instructions: '', result: '' });
    expect(masked.intentRefs).toBeUndefined();
    expect(accessViewSpy).toHaveBeenCalledTimes(1);

    // 含 waitingProposalIds 的任务同样不走跳过路径，坚持完整校验
    const noSourceTask = await fullRepo.assignPersonalAgentTask(owner, ws.id, {
      requestId: randomUUID(), name: '提议任务', instructions: '待确认草稿',
    }, makeServiceCred);
    await db.$transaction(async tx => {
      const { row, value } = await taskRecord(tx, ws.id, noSourceTask.id);
      await tx.mistCommandReceipt.updateMany({ where: { id: row.id }, data: { result: { revision: 0, __agentTask: { ...value, state: 'waiting_human', waitingProposalIds: ['prop-1'] } } } });
    });
    const prepareFileSpy = vi.spyOn(fullRepo as any, 'prepareFileAccess');
    const waiting = await fullRepo.getAgentTask(owner, ws.id, noSourceTask.id);
    expect(waiting).toMatchObject({ id: noSourceTask.id, state: 'waiting_human', waitingProposalIds: ['prop-1'] });
    expect(prepareFileSpy).toHaveBeenCalledTimes(1);
  });

  it('演示种子缓存返回深拷贝隔离状态，并按时间戳与角色权限区分缓存键', async () => {
    const files = new MistPrivateFiles(root);
    const fullContract = { createMistState, applyMistCommand, mistCommandPermission };
    let clock = '2026-12-12T04:00:00.000Z';
    const fullRepo = new MistRepository(db, fullContract, files, auth.authorize, () => new Date(clock));
    const owner = testActor('owner');

    const first = await fullRepo.create(owner, { name: '演示甲', slug: 'demo-a', seed: 'demo' });
    const second = await fullRepo.create(owner, { name: '演示乙', slug: 'demo-b', seed: 'demo' });
    expect(first.id).not.toBe(second.id);
    expect(first.state.settings.workspaceName).toBe('演示甲');
    expect(second.state.settings.workspaceName).toBe('演示乙');
    expect(first.state.settings.demoSeed?.seededAt).toBe('2026-12-12T04:00:00.000Z');
    expect(second.state.settings.demoSeed?.seededAt).toBe('2026-12-12T04:00:00.000Z');

    // 修改第一份工作区数据不污染缓存模板或第二份工作区
    db.workspaces.get(first.id).state.orders[0].customer = 'MUTATED-CUSTOMER';
    const third = await fullRepo.create(owner, { name: '演示丙', slug: 'demo-c', seed: 'demo' });
    expect(third.state.orders[0].customer).not.toBe('MUTATED-CUSTOMER');

    // 时钟变化时精确失效并按新时间生成
    clock = '2026-12-13T04:00:00.000Z';
    const nextDay = await fullRepo.create(owner, { name: '演示丁', slug: 'demo-d', seed: 'demo' });
    expect(nextDay.state.settings.demoSeed?.seededAt).toBe('2026-12-13T04:00:00.000Z');

    // 非测试默认时钟（如 development 交互建演示公司）不复用模板实体 UUID
    vi.stubEnv('NODE_ENV', 'development');
    try {
      const liveRepo = new MistRepository(db, fullContract, files, auth.authorize);
      const liveA = await liveRepo.create(owner, { name: '交互演示甲', slug: 'live-demo-a', seed: 'demo' });
      const liveB = await liveRepo.create(owner, { name: '交互演示乙', slug: 'live-demo-b', seed: 'demo' });
      expect(liveA.state.files[0].id).not.toBe(liveB.state.files[0].id);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('MistLocalDatabase 生产或默认始终执行 fsync，仅非生产显式 MIST_LOCAL_FSYNC=0 时跳过', async () => {
    const syncSpy = vi.fn().mockResolvedValue(undefined);
    const origOpen = fsPromises.open.bind(fsPromises);
    const openSpy = vi.spyOn(fsPromises, 'open').mockImplementation(async (...args: Parameters<typeof fsPromises.open>) => {
      const handle = await origOpen(...args);
      const origSync = handle.sync.bind(handle);
      handle.sync = async () => { syncSpy(); return origSync(); };
      return handle;
    });

    try {
      // 1. 默认（未设 MIST_LOCAL_FSYNC）必须 fsync
      vi.stubEnv('MIST_LOCAL_FSYNC', '');
      vi.stubEnv('NODE_ENV', 'test');
      const dir1 = await mkdtemp(path.join(tmpdir(), 'mist-fsync-default-'));
      try {
        const localDb = new MistLocalDatabase(dir1);
        await localDb.mistWorkspace.create({ data: { id: randomUUID(), ownerId: 'u', slug: 's', name: 'n', revision: 0, state: { schemaVersion: 1 } } });
        expect(syncSpy).toHaveBeenCalledTimes(1);
      } finally { await rm(dir1, { recursive: true, force: true }); }

      // 2. 非生产显式 MIST_LOCAL_FSYNC=0 跳过 fsync
      syncSpy.mockClear();
      vi.stubEnv('MIST_LOCAL_FSYNC', '0');
      vi.stubEnv('NODE_ENV', 'test');
      const dir2 = await mkdtemp(path.join(tmpdir(), 'mist-fsync-skip-'));
      try {
        const localDb = new MistLocalDatabase(dir2);
        await localDb.mistWorkspace.create({ data: { id: randomUUID(), ownerId: 'u', slug: 's', name: 'n', revision: 0, state: { schemaVersion: 1 } } });
        expect(syncSpy).not.toHaveBeenCalled();
      } finally { await rm(dir2, { recursive: true, force: true }); }

      // 3. 生产环境即便误设 MIST_LOCAL_FSYNC=0 仍强制 fsync
      syncSpy.mockClear();
      vi.stubEnv('MIST_LOCAL_FSYNC', '0');
      vi.stubEnv('NODE_ENV', 'production');
      const dir3 = await mkdtemp(path.join(tmpdir(), 'mist-fsync-prod-'));
      try {
        const localDb = new MistLocalDatabase(dir3);
        await localDb.mistWorkspace.create({ data: { id: randomUUID(), ownerId: 'u', slug: 's', name: 'n', revision: 0, state: { schemaVersion: 1 } } });
        expect(syncSpy).toHaveBeenCalledTimes(1);
      } finally { await rm(dir3, { recursive: true, force: true }); }
    } finally {
      openSpy.mockRestore();
      vi.unstubAllEnvs();
    }
  });

  it('accepts 48MP smartphone images in personal agent tasks while rejecting >100MP bombs and surfacing structured image decode errors', async () => {
    const localDb = new MistLocalDatabase(path.join(root, 'local-db'));
    const files = new MistPrivateFiles(path.join(root, 'files'));
    const fullContract = { createMistState, applyMistCommand, mistCommandPermission };
    const fullRepo = new MistRepository(localDb as any, fullContract, files, auth.authorize, () => new Date('2026-12-12T04:00:00Z'));
    const owner = testActor('owner');
    auth.users.get('owner')!.permissions = ['ai:chat', 'orders:read'];
    fullRepo.setPlatformTaskRuntime(() => true, async actor => ({ ...owner, ...actor, roles: owner.roles }));
    const ws = await fullRepo.create(owner, { name: '大图容错测试', seed: 'empty' });
    const makeServiceCred = (wid: string, iid: string, kid: string) => `bma1_${wid}_${iid}_${kid}_${'a'.repeat(43)}`;
    const makeTaskCred = (wid: string, tid: string, rid: string, nonce: string) => `bmt1_${wid}_${tid}_${rid}_${createHash('sha256').update(nonce).digest('base64url')}`;

    const photo48mp = await sharp({ create: { width: 8064, height: 6048, channels: 3, background: '#8899aa' } }).jpeg({ quality: 20 }).toBuffer();
    const task = await fullRepo.assignPersonalAgentTask(
      owner,
      ws.id,
      { requestId: randomUUID(), name: '48MP 核对', instructions: '识别 48MP 实拍图' },
      makeServiceCred,
      undefined,
      [{ bytes: photo48mp, name: 'phone48mp.jpg', mimeType: 'image/jpeg' }],
    );
    expect(task.attachments).toHaveLength(1);

    const bomb101mp = await sharp({ create: { width: 10050, height: 10050, channels: 3, background: '#8899aa' } }).jpeg({ quality: 20 }).toBuffer();
    await expect(fullRepo.assignPersonalAgentTask(
      owner,
      ws.id,
      { requestId: randomUUID(), name: '超限图拦截', instructions: '测试超限图' },
      makeServiceCred,
      undefined,
      [{ bytes: bomb101mp, name: 'bomb.jpg', mimeType: 'image/jpeg' }],
    )).rejects.toMatchObject({ code: 'INVALID_UPLOAD', status: 400 });

    const [job] = await fullRepo.duePlatformTasks(Date.now(), 5);
    const leaseActor = await fullRepo.claimPlatformTask(job, 'worker-48mp', makeTaskCred);
    expect(leaseActor).not.toBeNull();
    const rendered = new Map();
    const images = await fullRepo.platformTaskImages(leaseActor!, ws.id, rendered);
    expect(images).toEqual([{ name: 'phone48mp.jpg', url: expect.stringMatching(/^data:image\/jpeg;base64,/) }]);

    // If sharp fails with pixel limit or corrupt decode during platformTaskImages, repository surfaces structured MistApiError
    rendered.clear();
    const toBufferSpy = vi.spyOn(sharp.prototype, 'toBuffer')
      .mockRejectedValueOnce(new Error('Input image exceeds pixel limit'))
      .mockRejectedValueOnce(new Error('VipsJpeg: Premature end of JPEG file'));
    try {
      await expect(fullRepo.platformTaskImages(leaseActor!, ws.id, rendered)).rejects.toMatchObject({ code: 'INVALID_IMAGE_PIXELS', status: 422 });
      await expect(fullRepo.platformTaskImages(leaseActor!, ws.id, rendered)).rejects.toMatchObject({ code: 'INVALID_IMAGE', status: 422 });
    } finally {
      toBufferSpy.mockRestore();
    }
  });

  it('backfills legalName and englishName independently when initializing a new company library', async () => {
    const enOnlyCompanyId = randomUUID();
    const bothCompanyId = randomUUID();
    const localDb = new MemoryMistDatabase();
    localDb.companies.push(
      { id: enOnlyCompanyId, name: 'EN Only Co', legalName: null, englishName: 'EN Only Textile Ltd.' },
      { id: bothCompanyId, name: '双语织造', legalName: '双语织造有限公司', englishName: 'Bilingual Mill Ltd.' },
    );
    localDb.accounts.set('owner-en', { displayName: '林英文' });
    localDb.accounts.set('owner-both', { displayName: '陈双语' });
    localDb.companyMembers.push(
      { companyId: enOnlyCompanyId, userId: 'owner-en', status: 'active' },
      { companyId: bothCompanyId, userId: 'owner-both', status: 'active' },
    );

    const auth = testAuthority();
    auth.users.set('owner-en', { active: true, permissions: ['products:write'] });
    auth.users.set('owner-both', { active: true, permissions: ['products:write'] });
    const fullContract = { createMistState, applyMistCommand, mistCommandPermission };
    const fullRepo = new MistRepository(localDb as any, fullContract, new MistPrivateFiles(path.join(root, 'files-backfill')), auth.authorize);

    const enActor: TokenPayload = { ...testActor('owner-en'), companyId: enOnlyCompanyId, displayName: '林英文' };
    const enWorkspace = await fullRepo.create(enActor, { name: '默认名', seed: 'empty' }, true);
    expect(enWorkspace.state.settings.workspaceName).toBe('EN Only Co');
    expect(enWorkspace.state.settings.companyProfile).toMatchObject({
      legalName: '',
      englishName: 'EN Only Textile Ltd.',
    });

    const bothActor: TokenPayload = { ...testActor('owner-both'), companyId: bothCompanyId, displayName: '陈双语' };
    const bothWorkspace = await fullRepo.create(bothActor, { name: '默认名', seed: 'empty' }, true);
    expect(bothWorkspace.state.settings.workspaceName).toBe('双语织造');
    expect(bothWorkspace.state.settings.companyProfile).toMatchObject({
      legalName: '双语织造有限公司',
      englishName: 'Bilingual Mill Ltd.',
    });
  });

  it('W88-Fix-A isolates non-company sessions with explicit companyId: null filters and in-memory checks', async () => {
    const companyId = randomUUID();
    const userId = 'dual-user';
    const localDb = new MemoryMistDatabase();
    localDb.companyMembers.push({ companyId, userId, status: 'active' });
    localDb.accounts.set(userId, { displayName: '双身份账号' });

    const localAuth = testAuthority();
    localAuth.users.set(userId, { active: true, permissions: ['products:write', 'finance:write'] });

    const seenWheres: any[] = [];
    const ignoringWhereDb: any = {
      $transaction: (run: (tx: any) => Promise<any>) =>
        localDb.$transaction(tx => run({
          ...tx,
          mistWorkspace: {
            ...tx.mistWorkspace,
            // Record incoming where clauses AND intentionally return all rows from the tx snapshot to prove in-memory guards hold too.
            findMany: async (args: any = {}) => {
              seenWheres.push(args.where);
              return tx.mistWorkspace.findMany({});
            },
          },
        })),
    };

    const reviewContract = {
      ...testContract,
      getMistReviewTasks: (state: any) =>
        Array.isArray(state.reviews) ? state.reviews : [],
    };
    const isolatedRepo = new MistRepository(ignoringWhereDb, reviewContract, new MistPrivateFiles(path.join(root, 'files-w88-iso')), localAuth.authorize);

    const companyActor: TokenPayload = { ...testActor(userId), companyId, displayName: '双身份账号' };
    const personalActor: TokenPayload = { ...testActor(userId), displayName: '双身份账号' };

    const companyWs = await isolatedRepo.create(companyActor, { name: '公司空间', seed: 'empty' }, true);
    const companyRow = localDb.workspaces.get(companyWs.id)!;
    companyRow.ownerId = userId;
    companyRow.state.memberIds = [userId];
    companyRow.state.reviewerIds = [userId];
    companyRow.state.reviews = [{ id: 'co-rev-1', kind: 'order', status: 'pending', reviewerIds: [userId], requesterId: 'other', requiredPermission: 'products:write', submittedAt: '2026-12-19T00:00:00Z' }];

    // Add an archived company workspace owned by the same userId (simulated legacy row) to test listArchived.
    const archivedCompanyId = randomUUID();
    localDb.workspaces.set(archivedCompanyId, {
      ...structuredClone(companyRow),
      id: archivedCompanyId,
      name: '已归档公司空间',
      slug: 'archived-company',
      state: { ...structuredClone(companyRow.state), workspaceArchive: { at: '2026-12-19T00:00:00Z', actorId: userId } },
    });

    const personalWs = await isolatedRepo.create(personalActor, { name: '个人空间', slug: 'personal-one', seed: 'empty' });
    const personalRow = localDb.workspaces.get(personalWs.id)!;
    personalRow.state.reviewerIds = [userId];
    personalRow.state.reviews = [{ id: 'p-rev-1', kind: 'order', status: 'pending', reviewerIds: [userId], requesterId: 'other', requiredPermission: 'products:write', submittedAt: '2026-12-19T00:00:00Z' }];

    seenWheres.length = 0;
    const listed = await isolatedRepo.list(personalActor);
    expect(listed.map(w => w.id)).toEqual([personalWs.id]);
    expect(seenWheres[0]).toMatchObject({ companyId: null });

    seenWheres.length = 0;
    const summaries = await isolatedRepo.listSummaries(personalActor);
    expect(summaries.map(w => w.id)).toEqual([personalWs.id]);
    expect(seenWheres[0]).toMatchObject({ companyId: null });

    seenWheres.length = 0;
    const archived = await isolatedRepo.listArchived(personalActor);
    expect(archived).toEqual([]);
    expect(seenWheres[0]).toMatchObject({ ownerId: userId, companyId: null });

    seenWheres.length = 0;
    const defaultPersonal = await isolatedRepo.create(personalActor, { name: '默认空间', seed: 'empty' }, true);
    expect(defaultPersonal.id).toBe(personalWs.id);
    expect(seenWheres[0]).toMatchObject({ ownerId: userId, companyId: null });

    // When personal user owns NO workspace, default lookup must not join the company workspace via memberIds.
    const memberOnlyUser = 'member-only-dual';
    localAuth.users.set(memberOnlyUser, { active: true, permissions: ['products:write'] });
    companyRow.state.memberIds = [userId, memberOnlyUser];
    const memberOnlyActor: TokenPayload = { ...testActor(memberOnlyUser), displayName: '成员账号' };
    seenWheres.length = 0;
    const memberDefault = await isolatedRepo.create(memberOnlyActor, { name: '个人默认', seed: 'empty' }, true);
    expect(memberDefault.id).not.toBe(companyWs.id);
    expect(memberDefault.companyId ?? null).toBeNull();
    expect(seenWheres.every(w => w.companyId === null)).toBe(true);

    // listReviews must never return the company workspace's reviews for a non-company session.
    seenWheres.length = 0;
    const reviews = await isolatedRepo.listReviews(personalActor);
    expect(reviews.map((r: any) => r.id)).toEqual(['p-rev-1']);
    expect(seenWheres[0]).toMatchObject({ companyId: null });

    // Direct access to the company workspace via non-company session returns 404.
    await expect(isolatedRepo.get(personalActor, companyWs.id)).rejects.toMatchObject({ status: 404 });

    // Archiving the last personal workspace must create a new personal continuation, never selecting the company workspace.
    localDb.workspaces.get(personalWs.id)!.state.reviews[0].status = 'approved';
    seenWheres.length = 0;
    const archiveRes = await isolatedRepo.changeArchive(personalActor, personalWs.id, { requestId: 'archive-personal-w88', expectedRevision: 0 }, 'archive');
    expect(archiveRes.workspace.id).not.toBe(companyWs.id);
    expect(archiveRes.workspace.id).not.toBe(personalWs.id);
    expect(seenWheres[0]).toMatchObject({ ownerId: userId, companyId: null });

    // If a colliding row under (ownerId, slug='default') has a non-null companyId, fail closed instead of returning it.
    localDb.workspaces.get(companyWs.id)!.slug = 'default';
    await expect(isolatedRepo.create(personalActor, { name: '撞名测试', seed: 'empty' }, true)).rejects.toMatchObject({ code: 'WORKSPACE_STATE_CONFLICT', status: 409 });
  });

  it('W88-Fix-A scopes FOR UPDATE row locks by companyId to avoid cross-tenant lock contention', async () => {
    const companyA = randomUUID();
    const companyB = randomUUID();
    const userId = 'lock-tester';
    const localDb = new MemoryMistDatabase();
    localDb.companyMembers.push(
      { companyId: companyA, userId, status: 'active' },
      { companyId: companyB, userId, status: 'active' },
    );
    localDb.accounts.set(userId, { displayName: '锁测试' });
    const localAuth = testAuthority();
    localAuth.users.set(userId, { active: true, permissions: ['products:write', 'finance:write'] });

    const lockCalls: Array<{ sql: string; params: unknown[] }> = [];
    const spyDb: any = {
      $transaction: (run: (tx: any) => Promise<any>) =>
        localDb.$transaction(tx => run({
          ...tx,
          $queryRawUnsafe: async (sql: string, ...params: unknown[]) => {
            lockCalls.push({ sql, params });
            return [];
          },
        })),
    };

    const lockedRepo = new MistRepository(spyDb, testContract, new MistPrivateFiles(path.join(root, 'files-w88-lock')), localAuth.authorize);
    const actorA: TokenPayload = { ...testActor(userId), companyId: companyA };
    const actorB: TokenPayload = { ...testActor(userId), companyId: companyB };
    const personalActor: TokenPayload = { ...testActor(userId) };

    const wsA = await lockedRepo.create(actorA, { name: 'A公司库', seed: 'empty' }, true);
    const wsPersonal = await lockedRepo.create(personalActor, { name: '个人库', slug: 'personal-lock', seed: 'empty' });

    // Cross-tenant execute (own lock=true): company B targeting company A's workspace.
    lockCalls.length = 0;
    await expect(lockedRepo.execute(actorB, wsA.id, command('cross-exec', 0, 10))).rejects.toMatchObject({ status: 404 });
    expect(lockCalls).toEqual([{
      sql: 'SELECT "id" FROM "MistWorkspace" WHERE "id" = $1::uuid AND "companyId" = $2::uuid FOR NO KEY UPDATE',
      params: [wsA.id, companyB],
    }]);

    // Cross-tenant execute (own lock=true): non-company session targeting company A's workspace.
    lockCalls.length = 0;
    await expect(lockedRepo.execute(personalActor, wsA.id, command('personal-exec-co', 0, 10))).rejects.toMatchObject({ status: 404 });
    expect(lockCalls).toEqual([{
      sql: 'SELECT "id" FROM "MistWorkspace" WHERE "id" = $1::uuid AND "companyId" IS NULL FOR NO KEY UPDATE',
      params: [wsA.id],
    }]);

    // Cross-tenant decideReview: company B targeting company A's workspace.
    lockCalls.length = 0;
    await expect(lockedRepo.decideReview(actorB, wsA.id, 'rev-1', { requestId: 'cross-rev', expectedRevision: 0, decision: 'approved', note: 'nope' })).rejects.toMatchObject({ status: 404 });
    expect(lockCalls).toEqual([{
      sql: 'SELECT "id" FROM "MistWorkspace" WHERE "id" = $1::uuid AND "companyId" = $2::uuid FOR NO KEY UPDATE',
      params: [wsA.id, companyB],
    }]);

    // Cross-tenant decideReview: company A targeting a non-company workspace.
    lockCalls.length = 0;
    await expect(lockedRepo.decideReview(actorA, wsPersonal.id, 'rev-1', { requestId: 'co-rev-personal', expectedRevision: 0, decision: 'approved', note: 'nope' })).rejects.toMatchObject({ status: 404 });
    expect(lockCalls).toEqual([{
      sql: 'SELECT "id" FROM "MistWorkspace" WHERE "id" = $1::uuid AND "companyId" = $2::uuid FOR NO KEY UPDATE',
      params: [wsPersonal.id, companyA],
    }]);

    // Cross-tenant decideReview: non-company session targeting company A's workspace.
    lockCalls.length = 0;
    await expect(lockedRepo.decideReview(personalActor, wsA.id, 'rev-1', { requestId: 'personal-rev-co', expectedRevision: 0, decision: 'approved', note: 'nope' })).rejects.toMatchObject({ status: 404 });
    expect(lockCalls).toEqual([{
      sql: 'SELECT "id" FROM "MistWorkspace" WHERE "id" = $1::uuid AND "companyId" IS NULL FOR NO KEY UPDATE',
      params: [wsA.id],
    }]);

    // Same-tenant localMode preserves the MistLocalDatabase-compatible FOR NO KEY UPDATE SQL shape.
    vi.stubEnv('MIST_LOCAL_WORKSPACE', '1');
    vi.stubEnv('NODE_ENV', 'test');
    try {
      const localActor: TokenPayload = { ...testActor(userId), mistLocal: true } as any;
      lockCalls.length = 0;
      await lockedRepo.execute(localActor, wsPersonal.id, command('local-exec', 0, 5));
      expect(lockCalls).toEqual([{
        sql: 'SELECT "id" FROM "MistWorkspace" WHERE "id" = $1::uuid FOR NO KEY UPDATE',
        params: [wsPersonal.id],
      }]);
    } finally {
      vi.unstubAllEnvs();
    }

    // NODE_ENV=production with forged mistLocal: true must NOT bypass companyId IS NULL lock scoping.
    vi.stubEnv('MIST_LOCAL_WORKSPACE', '1');
    vi.stubEnv('NODE_ENV', 'production');
    try {
      const forgedActor: TokenPayload = { ...testActor(userId), mistLocal: true } as any;
      lockCalls.length = 0;
      await expect(lockedRepo.execute(forgedActor, wsA.id, command('forged-local-prod', 0, 5))).rejects.toMatchObject({ status: 404 });
      expect(lockCalls).toEqual([{
        sql: 'SELECT "id" FROM "MistWorkspace" WHERE "id" = $1::uuid AND "companyId" IS NULL FOR NO KEY UPDATE',
        params: [wsA.id],
      }]);
    } finally {
      vi.unstubAllEnvs();
    }

    // decideReview rejects malformed UUIDs with strict 400 matching own().
    await expect(lockedRepo.decideReview(actorA, '00000000-0000-0000-0000-000000000000', 'rev-1', { requestId: 'bad-uuid', expectedRevision: 0, decision: 'approved', note: 'bad' })).rejects.toMatchObject({ code: 'INVALID_INPUT', status: 400 });
  });

  it('W88-Fix-A R2 isolates writeTransact queues by companyId and keeps real MistLocalDatabase working', async () => {
    // 1. writeTransact queue isolation: company A holding a slow tx must not block company B for the same workspaceId string.
    const companyA = randomUUID();
    const companyB = randomUUID();
    const sharedWorkspaceId = randomUUID();
    const order: string[] = [];
    let releaseA!: () => void;
    const gateA = new Promise<void>(resolve => { releaseA = resolve; });
    const fakePrisma = {
      $transaction: async (run: (tx: any) => Promise<any>) => run({}),
    };
    const queueRepo = new MistRepository(fakePrisma, testContract, new MistPrivateFiles(path.join(root, 'files-w88-queue')), auth.authorize);
    const pA = (queueRepo as any).writeTransact(sharedWorkspaceId, async () => {
      order.push('A-start');
      await gateA;
      order.push('A-end');
      return 'A';
    }, companyA);
    const pB = (queueRepo as any).writeTransact(sharedWorkspaceId, async () => {
      order.push('B-done');
      return 'B';
    }, companyB);
    await expect(pB).resolves.toBe('B');
    expect(order).toEqual(['A-start', 'B-done']);
    releaseA();
    await expect(pA).resolves.toBe('A');
    expect(order).toEqual(['A-start', 'B-done', 'A-end']);

    // 2. Real MistLocalDatabase instance works cleanly even with a non-mistLocal actor.
    const localDb = new MistLocalDatabase(path.join(root, 'real-local-w88'));
    await localDb.ready;
    const localRepo = new MistRepository(localDb, testContract, new MistPrivateFiles(path.join(root, 'files-real-local-w88')), auth.authorize);
    const actor = testActor();
    const created = await localRepo.create(actor, { name: '本地回归', seed: 'empty' }, true);
    expect((await localRepo.list(actor)).map(w => w.id)).toEqual([created.id]);
    expect((await localRepo.listSummaries(actor)).map(w => w.id)).toEqual([created.id]);
    expect(await localRepo.listArchived(actor)).toEqual([]);
    const updated = await localRepo.execute(actor, created.id, command('local-real-cmd', 0, 42));
    expect(updated.workspace.state.money.cents).toBe(42);
    const archived = await localRepo.changeArchive(actor, created.id, { requestId: 'local-real-archive', expectedRevision: 1 }, 'archive');
    expect(archived.workspace.id).not.toBe(created.id);
    expect((await localRepo.listArchived(actor)).map(w => w.id)).toEqual([created.id]);
  });

  it('W109 bounds non-company mistWorkspace.findMany calls with take: 200 and preserves create retry semantics', async () => {
    const findManyCalls: any[] = [];
    const actor = testActor();
    const row = {
      id: '00000000-0000-4000-8000-000000000099',
      ownerId: actor.userId,
      companyId: null,
      slug: 'default',
      name: '示例',
      revision: 0,
      state: testContract.createMistState({ now: '2026-11-01T00:00:00.000Z', actorName: actor.displayName!, id: () => 'w1' }, 'empty'),
      createdAt: new Date('2026-11-01T00:00:00.000Z'),
      updatedAt: new Date('2026-11-01T00:00:00.000Z'),
    };
    let createCalls = 0;
    let createFailure: Error | undefined;
    const db = {
      $transaction: async (fn: (tx: any) => Promise<any>) => fn({
        $queryRawUnsafe: async () => [],
        mistWorkspace: {
          findMany: async (args: any) => {
            findManyCalls.push(args);
            return findManyCalls.length === 4 ? [] : [structuredClone(row)];
          },
          findUnique: async () => null,
          findFirst: async () => structuredClone(row),
          create: async ({ data }: any) => {
            createCalls++;
            if (createFailure) {
              const err = createFailure;
              createFailure = undefined;
              throw err;
            }
            return { ...structuredClone(data), createdAt: new Date(), updatedAt: new Date() };
          },
        },
        mistCommandReceipt: {
          findUnique: async () => null,
          findMany: async () => [],
          create: async ({ data }: any) => data,
        },
      }),
    };
    const r = new MistRepository(db as any, testContract, new MistPrivateFiles(path.join(root, 'files-w109')), async (_d, a) => a);
    await r.list(actor);
    await r.listSummaries(actor);
    await r.listArchived(actor);
    await r.create(actor, { name: '共享探测', seed: 'empty' }, true);
    expect(findManyCalls.length).toBe(5);
    expect(findManyCalls.every(args => args.take === 200)).toBe(true);

    // P2002 / P2034 触发重开 create()；非重试错误直接抛出不重试
    createCalls = 0;
    createFailure = Object.assign(new Error('dup'), { code: 'P2002' });
    await r.create(actor, { name: '重试一', seed: 'empty', requestId: 'req-p2002' }, false);
    expect(createCalls).toBe(2);

    createCalls = 0;
    createFailure = Object.assign(new Error('conflict'), { code: 'P2034' });
    await r.create(actor, { name: '重试二', seed: 'empty', requestId: 'req-p2034' }, false);
    expect(createCalls).toBe(2);

    createCalls = 0;
    createFailure = Object.assign(new Error('boom'), { code: '08006' });
    await expect(r.create(actor, { name: '失败', seed: 'empty', requestId: 'req-fatal' }, false)).rejects.toMatchObject({ code: '08006' });
    expect(createCalls).toBe(1);

    // 前 200 个为已归档、第 201 个为活跃：activeWorkspace / create(defaultOnly) 游标翻页命中第 201 个，不误建空间
    const baseTime = Date.parse('2026-11-02T00:00:00.000Z');
    const manyRows = Array.from({ length: 201 }, (_, idx) => {
      const id = `00000000-0000-4000-8000-${String(201 - idx).padStart(12, '0')}`;
      const state = testContract.createMistState({ now: '2026-11-01T00:00:00.000Z', actorName: actor.displayName!, id: () => 'w-' + idx }, 'empty');
      if (idx < 200) state.workspaceArchive = { at: '2026-11-01T00:00:00.000Z', actorId: actor.userId };
      return {
        id,
        ownerId: actor.userId,
        companyId: null,
        slug: idx === 200 ? 'active-201' : `arch-${idx}`,
        name: idx === 200 ? '第201活跃空间' : `已归档-${idx}`,
        revision: 0,
        state,
        createdAt: new Date(baseTime - idx * 1000),
        updatedAt: new Date(baseTime - idx * 1000),
      };
    });
    const filterPaged = (source: any[], args: any) => {
      let rows = [...source];
      const cursorOr = args.where?.AND?.[1]?.OR;
      if (cursorOr) {
        const ltTime = cursorOr[0].updatedAt.lt.valueOf();
        const eqTime = cursorOr[1].updatedAt.valueOf();
        const ltId = cursorOr[1].id.lt;
        rows = rows.filter(x => x.updatedAt.valueOf() < ltTime || (x.updatedAt.valueOf() === eqTime && x.id < ltId));
      }
      rows.sort((a, b) => b.updatedAt.valueOf() - a.updatedAt.valueOf() || (b.id < a.id ? -1 : b.id > a.id ? 1 : 0));
      return rows.slice(0, args.take).map(x => structuredClone(x));
    };
    let pagedCreateCalls = 0;
    const pagedDb = {
      $transaction: async (fn: (tx: any) => Promise<any>) => fn({
        $queryRawUnsafe: async () => [],
        mistWorkspace: {
          findMany: async (args: any) => filterPaged(manyRows, args),
          findUnique: async ({ where }: any) => structuredClone(manyRows.find(x => x.id === where.id) ?? null),
          findFirst: async () => null,
          create: async () => { pagedCreateCalls++; throw new Error('should not create'); },
        },
        mistCommandReceipt: {
          findUnique: async () => null,
          findMany: async () => [],
          create: async ({ data }: any) => data,
        },
      }),
    };
    const pagedRepo = new MistRepository(pagedDb as any, testContract, new MistPrivateFiles(path.join(root, 'files-w109-paged')), async (_d, a) => a);
    const foundDefault = await pagedRepo.create(actor, { name: '默认探测', seed: 'empty' }, true);
    expect(foundDefault.id).toBe(manyRows[200].id);
    expect(pagedCreateCalls).toBe(0);
    const activeFromHelper = await (pagedRepo as any).activeWorkspace((pagedDb as any).$transaction ? { mistWorkspace: { findMany: async (args: any) => filterPaged(manyRows, args), findUnique: async ({ where }: any) => structuredClone(manyRows.find(x => x.id === where.id) ?? null), create: async () => { pagedCreateCalls++; throw new Error('should not create'); } } } : null, actor);
    expect(activeFromHelper.id).toBe(manyRows[200].id);
    expect(pagedCreateCalls).toBe(0);
    expect((await pagedRepo.listArchived(actor))).toHaveLength(200);

    // 超过 20 * 200 个归档空间仍无活跃时，fail-closed 抛 WORKSPACE_SCAN_LIMIT (503) 绝不误建
    const allArchived = Array.from({ length: 4200 }, (_, idx) => {
      const id = `00000000-0000-4000-9000-${String(4200 - idx).padStart(12, '0')}`;
      const state = testContract.createMistState({ now: '2026-11-01T00:00:00.000Z', actorName: actor.displayName!, id: () => 'a-' + idx }, 'empty');
      state.workspaceArchive = { at: '2026-11-01T00:00:00.000Z', actorId: actor.userId };
      return {
        id,
        ownerId: actor.userId,
        companyId: null,
        slug: `arch-all-${idx}`,
        name: `归档-${idx}`,
        revision: 0,
        state,
        createdAt: new Date(baseTime - idx * 1000),
        updatedAt: new Date(baseTime - idx * 1000),
      };
    });
    const overflowRepo = new MistRepository({
      $transaction: async (fn: (tx: any) => Promise<any>) => fn({
        $queryRawUnsafe: async () => [],
        mistWorkspace: {
          findMany: async (args: any) => filterPaged(allArchived, args),
          findUnique: async () => null,
          create: async () => { throw new Error('should not create'); },
        },
      }),
    } as any, testContract, new MistPrivateFiles(path.join(root, 'files-w109-overflow')), async (_d, a) => a);
    await expect(overflowRepo.create(actor, { name: '溢出错', seed: 'empty' }, true)).rejects.toMatchObject({ code: 'WORKSPACE_SCAN_LIMIT', status: 503 });
  });

  it('W159: platformTaskCapabilities and assertMailSync use lightweight metadata queries on company workspaces without weakening checks', async () => {
    const companyId = randomUUID();
    const workspaceId = randomUUID();
    const accountId = 'acc-mail-1';
    const userId = 'u-mail-1';
    const actor: TokenPayload = { ...testActor(userId), roles: ['sales'], companyId, permissions: ['ai:chat', 'emails:read', 'emails:write'] };
    const noChatActor: TokenPayload = { ...testActor(userId), roles: ['sales'], companyId, permissions: ['emails:read', 'emails:write'] };
    const noMailActor: TokenPayload = { ...testActor(userId), roles: ['sales'], companyId, permissions: ['ai:chat'] };
    const otherTenantActor: TokenPayload = { ...testActor(userId), roles: ['sales'], companyId: randomUUID(), permissions: ['ai:chat', 'emails:read', 'emails:write'] };
    const { receiveSource, RECEIVING_FIELD, RECEIVING_HASH } = await import('./mail/receiverRegistry');
    const account = {
      id: accountId,
      ownerId: userId,
      memberIds: [],
      address: 'sales@example.test',
      kind: 'personal',
      credentialSet: true,
      removed: false,
      example: false,
      sourceGeneration: 1,
      transport: { username: 'sales@example.test', imapHost: 'imap.example.test', imapPort: 993, imapSecure: true },
    };
    const sourceHash = receiveSource(account as any);
    const activeLease = {
      id: 'lease-1',
      workspaceId,
      accountId,
      actorId: userId,
      sourceHash,
      background: false,
      expiresAt: Date.now() + 60_000,
    };
    let currentAccount: any = structuredClone(account);
    let currentRegistry: any = {
      id: 'reg-1',
      workspaceId,
      actorId: userId,
      inputHash: RECEIVING_HASH,
      result: {
        revision: 0,
        [RECEIVING_FIELD]: {
          schemaVersion: 1,
          workspaceId,
          accountId,
          ownerId: userId,
          sourceHash,
          version: 1,
          enabled: true,
          lease: activeLease,
        },
      },
    };
    const findFirst = vi.fn(async (args: any) => {
      if (args?.select) {
        return { id: workspaceId, companyId, ownerId: 'owner-other' };
      }
      throw new Error('must not load full workspace JSONB state');
    });
    const queryRawUnsafe = vi.fn(async (_sql: string, wId: string, cId: string, aId: string) => {
      expect(wId).toBe(workspaceId);
      expect(cId).toBe(companyId);
      expect(aId).toBe(accountId);
      return currentAccount ? [{ account: currentAccount }] : [];
    });
    const db = {
      $transaction: async (fn: (tx: any) => Promise<any>) => fn({
        mistWorkspace: { findFirst },
        mistCommandReceipt: { findUnique: async () => currentRegistry },
        $queryRawUnsafe: queryRawUnsafe,
      }),
    };
    const repo = new MistRepository(db as any, testContract, new MistPrivateFiles(path.join(root, 'files-w159')), async (_db, prior, perm) => {
      if (perm && typeof perm === 'string' && !(prior.permissions ?? []).includes(perm)) {
        throw new MistApiError('FORBIDDEN', 'forbidden', 403);
      }
      return prior;
    });
    repo.setPlatformTaskRuntime(() => true);

    expect(await repo.platformTaskCapabilities(actor, workspaceId)).toEqual({ platformAvailable: true });
    expect(await repo.platformTaskCapabilities(noChatActor, workspaceId)).toEqual({ platformAvailable: false });
    await expect(repo.platformTaskCapabilities(otherTenantActor, workspaceId)).rejects.toMatchObject({ status: 404 });
    expect(findFirst).toHaveBeenCalledWith({ where: { id: workspaceId }, select: { id: true, companyId: true, ownerId: true } });
    expect(queryRawUnsafe).not.toHaveBeenCalled();

    // assertMailSync without lease does not query JSONB at all
    await repo.assertMailSync(actor, workspaceId);
    expect(queryRawUnsafe).not.toHaveBeenCalled();
    await expect(repo.assertMailSync(noMailActor, workspaceId)).rejects.toMatchObject({ status: 403 });
    await expect(repo.assertMailSync(otherTenantActor, workspaceId)).rejects.toMatchObject({ status: 404 });

    // assertMailSync with lease projects only the single account and enforces fail-closed lease checks
    await repo.assertMailSync({ ...actor, mailSyncLease: activeLease }, workspaceId);
    expect(queryRawUnsafe).toHaveBeenCalledTimes(1);

    currentAccount = { ...account, removed: true };
    await expect(repo.assertMailSync({ ...actor, mailSyncLease: activeLease }, workspaceId)).rejects.toMatchObject({ code: 'MAIL_SYNC_STOPPED', status: 409 });

    currentAccount = undefined;
    await expect(repo.assertMailSync({ ...actor, mailSyncLease: activeLease }, workspaceId)).rejects.toMatchObject({ code: 'MAIL_SYNC_STOPPED', status: 409 });

    currentAccount = { ...account, ownerId: 'another-user', memberIds: [] };
    await expect(repo.assertMailSync({ ...actor, mailSyncLease: activeLease }, workspaceId)).rejects.toMatchObject({ code: 'MAIL_SYNC_STOPPED', status: 409 });

    currentAccount = structuredClone(account);
    currentRegistry = {
      ...currentRegistry,
      result: {
        revision: 0,
        [RECEIVING_FIELD]: { ...currentRegistry.result[RECEIVING_FIELD], lease: { ...activeLease, id: 'stolen-lease' } },
      },
    };
    await expect(repo.assertMailSync({ ...actor, mailSyncLease: activeLease }, workspaceId)).rejects.toMatchObject({ code: 'MAIL_SYNC_STOPPED', status: 409 });
  });

  it('W160: assertMailSync orders duplicate account ids by JSONB ordinality and falls back on MistLocalDatabase with companyId', async () => {
    const companyId = randomUUID();
    const workspaceId = randomUUID();
    const accountId = 'acc-dup-1';
    const userId = 'u-dup-1';
    const actor: TokenPayload = { ...testActor(userId), roles: ['sales'], companyId, permissions: ['emails:read', 'emails:write'] };
    const { receiveSource, RECEIVING_FIELD, RECEIVING_HASH, RECEIVING_PREFIX } = await import('./mail/receiverRegistry');
    const activeAccount = {
      id: accountId,
      ownerId: userId,
      memberIds: [],
      address: 'dup@example.test',
      kind: 'personal',
      credentialSet: true,
      removed: false,
      example: false,
      sourceGeneration: 1,
      transport: { username: 'dup@example.test', imapHost: 'imap.example.test', imapPort: 993, imapSecure: true },
    };
    const removedDuplicate = { ...activeAccount, removed: true };
    const sourceHash = receiveSource(activeAccount as any);
    const activeLease = {
      id: 'lease-dup-1',
      workspaceId,
      accountId,
      actorId: userId,
      sourceHash,
      background: false,
      expiresAt: Date.now() + 60_000,
    };
    const registryRecord = {
      id: 'reg-dup-1',
      workspaceId,
      requestId: RECEIVING_PREFIX + accountId,
      actorId: userId,
      inputHash: RECEIVING_HASH,
      result: {
        revision: 0,
        [RECEIVING_FIELD]: {
          schemaVersion: 1,
          workspaceId,
          accountId,
          ownerId: userId,
          sourceHash,
          version: 1,
          enabled: true,
          lease: activeLease,
        },
      },
    };

    // 1. JSONB query must preserve array ordinality (ORDER BY t.ord LIMIT 1) to match JS .find().
    let accountsArray: any[] = [activeAccount, removedDuplicate];
    const capturedSql: string[] = [];
    const db = {
      $transaction: async (fn: (tx: any) => Promise<any>) => fn({
        mistWorkspace: {
          findFirst: async () => ({ id: workspaceId, companyId, ownerId: 'owner-other' }),
        },
        mistCommandReceipt: { findUnique: async () => registryRecord },
        $queryRawUnsafe: async (sql: string, wId: string, cId: string, aId: string) => {
          capturedSql.push(sql);
          expect(wId).toBe(workspaceId);
          expect(cId).toBe(companyId);
          expect(aId).toBe(accountId);
          const ordered = accountsArray
            .map((elem, idx) => ({ elem, ord: idx + 1 }))
            .filter(entry => entry.elem.id === aId)
            .sort((a, b) => a.ord - b.ord);
          return ordered.length ? [{ account: ordered[0].elem }] : [];
        },
      }),
    };
    const repo = new MistRepository(db as any, testContract, new MistPrivateFiles(path.join(root, 'files-w160-ord')), async (_db, prior) => prior);

    await repo.assertMailSync({ ...actor, mailSyncLease: activeLease }, workspaceId);
    expect(capturedSql[0]).toContain('WITH ORDINALITY AS t(elem, ord)');
    expect(capturedSql[0]).toContain('ORDER BY t.ord LIMIT 1');

    // First matching element removed -> rejects even if a later duplicate id is active (JS .find() parity).
    accountsArray = [removedDuplicate, activeAccount];
    await expect(repo.assertMailSync({ ...actor, mailSyncLease: activeLease }, workspaceId)).rejects.toMatchObject({ code: 'MAIL_SYNC_STOPPED', status: 409 });

    // 2. MistLocalDatabase encountering a companyId row must fall back to own() instead of executing raw SQL and throwing 500.
    const localDb = new MistLocalDatabase(path.join(root, 'local-w160-mail'));
    await localDb.ready;
    const localRepo = new MistRepository(localDb, testContract, new MistPrivateFiles(path.join(root, 'files-w160-local')), async (_db, prior) => prior);
    await localDb.mistWorkspace.create({
      data: {
        id: workspaceId,
        companyId,
        ownerId: userId,
        slug: 'w160-local-co',
        revision: 0,
        state: { money: { cents: 0 }, email: { accounts: [activeAccount] } },
      },
    });
    await localDb.mistCommandReceipt.create({ data: registryRecord });
    await expect(localRepo.assertMailSync({ ...actor, mailSyncLease: activeLease }, workspaceId)).resolves.toBeUndefined();

    // And fail-closed when the account is removed in MistLocalDatabase.
    await localDb.mistWorkspace.update({
      where: { id: workspaceId },
      data: { state: { money: { cents: 0 }, email: { accounts: [removedDuplicate] } } },
    });
    await expect(localRepo.assertMailSync({ ...actor, mailSyncLease: activeLease }, workspaceId)).rejects.toMatchObject({ code: 'MAIL_SYNC_STOPPED', status: 409 });
  });
});
