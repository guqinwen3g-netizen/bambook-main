import sharp from 'sharp';
import express from 'express';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it,vi } from 'vitest';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createMistRouter, defaultAgentDelegation } from './route';
import { MistRepository, type MistContract } from './repository';
import * as mistContract from '../shared/mistWorkspace';
import { MistPrivateFiles } from './files';
import { MemoryMistDatabase, testAuthority, testActor, testContract } from './__tests__/support';
import {createMistLocalRuntime} from './local';
import {createMistServer} from './server';
let root: string, app: express.Express, auth: ReturnType<typeof testAuthority>;
beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), 'mist-http-')); auth = testAuthority();
  const repo = new MistRepository(new MemoryMistDatabase(), testContract, new MistPrivateFiles(root), auth.authorize);
  app = express(); app.use(express.json());
  app.use('/api/mist', createMistRouter({ repository: repo, authenticate: (req, res, next) => {
    const id = req.headers['x-test-user']; if (typeof id !== 'string') { res.status(401).json({ error: 'UNAUTHORIZED' }); return; }
    (req as any).actor = testActor(id); next();
  } }));
});
afterEach(async () => { await rm(root, { recursive: true, force: true }); });
describe('Mist workspace HTTP contracts', () => {
  it('keeps other companies readable while one company queues full snapshots', async () => {
    const repo = new MistRepository(new MemoryMistDatabase(), testContract, new MistPrivateFiles(root), auth.authorize);
    const authenticated: string[] = [];
    const started: string[] = [];
    let release!: () => void;
    const busy = new Promise<void>(resolve => { release = resolve; });
    const snapshot: MistRepository['get'] = async (actor, id) => {
      started.push(actor.userId);
      if (actor.companyId === 'busy-company') await busy;
      return { id, ownerId: actor.userId } as Awaited<ReturnType<MistRepository['get']>>;
    };
    vi.spyOn(repo, 'get').mockImplementation(snapshot);
    vi.spyOn(repo, 'create').mockImplementation(actor => snapshot(actor, 'busy'));
    vi.spyOn(repo, 'list').mockImplementation(async actor => [await snapshot(actor, 'busy')]);
    vi.spyOn(repo, 'listSummaries').mockResolvedValue([]);
    const isolated = express().use('/api/mist', createMistRouter({ repository: repo, authenticate: (req, _res, next) => {
      const id = String(req.headers['x-test-user']);
      authenticated.push(id);
      (req as any).actor = { ...testActor(id), companyId: id === 'quiet' ? 'quiet-company' : 'busy-company' };
      next();
    } }));
    const read = (user: string, id: string) => request(isolated).get('/api/mist/workspaces/' + id).set('x-test-user', user).then(response => response);
    const pending = [read('busy-first', 'busy'), read('busy-second', 'busy'), read('busy-third', 'busy')];
    try {
      await vi.waitFor(() => expect(started).toHaveLength(3));
      pending.push(read('busy-fourth', 'default'));
      pending.push(request(isolated).get('/api/mist/workspaces').set('x-test-user', 'busy-fifth').then(response => response));
      await vi.waitFor(() => expect(authenticated).toEqual(expect.arrayContaining(['busy-fourth', 'busy-fifth'])));
      const quiet = await read('quiet', 'quiet');
      const summaries = await request(isolated).get('/api/mist/workspaces?summary=1').set('x-test-user', 'busy-summary');
      expect(summaries.body.workspaces).toEqual([]);
      expect(quiet.status).toBe(200);
      expect(quiet.body.workspace).toEqual({ id: 'quiet', ownerId: 'quiet' });
      expect(started).not.toContain('busy-fourth');
      expect(started).not.toContain('busy-fifth');
    } finally {
      release();
      await Promise.all(pending);
    }
    const completed = await Promise.all(pending);
    expect(completed.slice(0, 4).map(response => response.body.workspace.ownerId)).toEqual(['busy-first', 'busy-second', 'busy-third', 'busy-fourth']);
    expect(completed[4].body.workspaces).toEqual([{ id: 'busy', ownerId: 'busy-fifth' }]);
  });
  it('protects the dedicated quote advisor with real workspace authorization and rejects forged identity',async()=>{
    await request(app).post('/api/mist/workspaces/foreign/quotation-cost-advisor').send({}).expect(401);
    const workspace=(await request(app).get('/api/mist/workspaces/default').set('x-test-user','owner').expect(200)).body.workspace;
    await request(app).post(`/api/mist/workspaces/${workspace.id}/quotation-cost-advisor`).set('x-test-user','other').send({}).expect(403);
    auth.users.get('owner')!.permissions.push('ai:chat','quotations:read');
    await request(app).post(`/api/mist/workspaces/${workspace.id}/quotation-cost-advisor`).set('x-test-user','owner').send({ownerId:'owner',actor:{userId:'owner'}}).expect(400);
    const after=(await request(app).get(`/api/mist/workspaces/${workspace.id}`).set('x-test-user','owner').expect(200)).body.workspace;expect(after).toEqual(workspace);
  });
  it('preserves independent local JSON business records and attachment bytes across archive and restore',async()=>{vi.stubEnv('MIST_LOCAL_WORKSPACE','1');vi.stubEnv('NODE_ENV','test');try{const local=createMistLocalRuntime({directory:path.join(root,'isolated-local')});await local.ready;const client=request.agent(createMistServer(undefined,{local}));await client.get('/api/mist/session').expect(200);const original=(await client.get('/api/mist/workspaces/default').expect(200)).body.workspace;const bytes=Buffer.from([0,255,128,1,2,3]);const upload=await client.post(`/api/mist/workspaces/${original.id}/files`).field('requestId','original-file').field('expectedRevision','0').attach('file',bytes,{filename:'original.bin',contentType:'application/octet-stream'}).expect(201);const saved=upload.body.workspace,file=saved.state.files.at(-1);const archived=await client.post(`/api/mist/workspaces/${original.id}/archive`).send({requestId:'local-archive',expectedRevision:1}).expect(200);expect(archived.body.workspace.id).not.toBe(original.id);await client.get(`/api/mist/workspaces/${original.id}`).expect(404);const restored=await client.post(`/api/mist/workspaces/${original.id}/restore`).send({requestId:'local-restore',expectedRevision:2}).expect(200);expect(restored.body.workspace.state.orders).toEqual(saved.state.orders);expect(restored.body.workspace.state.orderLines).toEqual(saved.state.orderLines);expect(restored.body.workspace.state.files).toEqual(saved.state.files);expect(restored.body.workspace.state.platform).toEqual(saved.state.platform);const download=await client.get(`/api/mist/workspaces/${original.id}/files/${file.id}`).expect(200);expect(download.body).toEqual(bytes);}finally{vi.unstubAllEnvs();}});
  it('archives and restores through owner-only idempotent routes without deleting business state',async()=>{const original=(await request(app).get('/api/mist/workspaces/default').set('x-test-user','owner')).body.workspace;const body={requestId:'archive-http',expectedRevision:0};const saved=await request(app).post(`/api/mist/workspaces/${original.id}/archive`).set('x-test-user','owner').send(body).expect(200);expect(saved.body.workspace.id).not.toBe(original.id);await request(app).get(`/api/mist/workspaces/${original.id}`).set('x-test-user','owner').expect(404);const trash=await request(app).get('/api/mist/workspaces/archived').set('x-test-user','owner').expect(200);expect(trash.body.workspaces.map((row:any)=>row.id)).toContain(original.id);const defaults=await request(app).get('/api/mist/workspaces/default').set('x-test-user','owner').expect(200);expect(defaults.body.workspace.id).toBe(saved.body.workspace.id);const replay=await request(app).post(`/api/mist/workspaces/${original.id}/archive`).set('x-test-user','owner').send(body).expect(200);expect(replay.body.receipt).toEqual(saved.body.receipt);await request(app).post(`/api/mist/workspaces/${original.id}/restore`).set('x-test-user','other').send({requestId:'foreign-restore',expectedRevision:1}).expect(404);const restored=await request(app).post(`/api/mist/workspaces/${original.id}/restore`).set('x-test-user','owner').send({requestId:'restore-http',expectedRevision:1}).expect(200);expect(restored.body.workspace.id).toBe(original.id);expect(restored.body.workspace.state.money).toEqual(original.state.money);expect(restored.body.workspace.state.workspaceArchive).toBeUndefined();});
  it('serves the lightweight revision head only to the owner or authorized members', async () => {
    const workspace = (await request(app).get('/api/mist/workspaces/default').set('x-test-user', 'owner').expect(200)).body.workspace;
    expect((await request(app).get(`/api/mist/workspaces/${workspace.id}/revision`).set('x-test-user', 'owner').expect(200)).body).toEqual({ id: workspace.id, revision: workspace.revision });
    await request(app).get(`/api/mist/workspaces/${workspace.id}/revision`).set('x-test-user', 'other').expect(404);
    await request(app).get('/api/mist/workspaces/not-a-uuid/revision').set('x-test-user', 'owner').expect(400);
  });
  it('default middleware rejects absent, invalid and API-key credentials before repository access', async () => {
    const productionGuard = express(); productionGuard.use(express.json());
    productionGuard.use('/api/mist', createMistRouter({ repository: {} as MistRepository }));
    expect((await request(productionGuard).get('/api/mist/workspaces/default')).status).toBe(401);
    expect((await request(productionGuard).get('/api/mist/workspaces/default').set('Authorization', 'Bearer invalid')).status).toBe(401);
    expect((await request(productionGuard).get('/api/mist/workspaces/default').set('X-Bambook-API-Key', 'test-key')).status).toBe(401);
    expect((await request(productionGuard).post('/api/mist/workspaces').send({ ownerId: 'owner', actor: { userId: 'owner' }, name: 'Forged' })).status).toBe(401);
  });
  it('requires a real authenticated subject and rejects client-supplied owner or actor', async () => {
    expect((await request(app).get('/api/mist/workspaces/default')).status).toBe(401);
    expect((await request(app).post('/api/mist/workspaces').set('x-test-user', 'owner').send({ name: 'x', ownerId: 'other' })).status).toBe(400);
    const workspace = (await request(app).get('/api/mist/workspaces/default').set('x-test-user', 'owner')).body.workspace;
    expect((await request(app).post(`/api/mist/workspaces/${workspace.id}/commands`).set('x-test-user', 'owner').send({ requestId: 'a', expectedRevision: 0, actor: { userId: 'other' }, command: { type: 'notes.add', payload: { text: 'x' } } })).status).toBe(400);
    expect((await request(app).get(`/api/mist/workspaces/${workspace.id}`).set('x-test-user', 'other')).status).toBe(404);
    auth.users.get('owner')!.active = false;
    expect((await request(app).get(`/api/mist/workspaces/${workspace.id}`).set('x-test-user', 'owner')).status).toBe(401);
  });
  it('does not treat a filename field as an uploaded file and leaves the workspace unchanged', async () => {
    const workspace = (await request(app).get('/api/mist/workspaces/default').set('x-test-user', 'owner')).body.workspace;
    const response = await request(app).post(`/api/mist/workspaces/${workspace.id}/files`).set('x-test-user', 'owner').field('requestId', 'name-only').field('expectedRevision', '0');
    expect(response.status).toBe(400); expect(response.body.error.code).toBe('FILE_REQUIRED');
    const current = (await request(app).get(`/api/mist/workspaces/${workspace.id}`).set('x-test-user', 'owner')).body.workspace;
    expect(current.revision).toBe(0); expect(current.state.files).toEqual([]);
  });
  it('uploads actual multipart bytes, downloads only within the owner workspace and replays the same request', async () => {
    const workspace = (await request(app).get('/api/mist/workspaces/default').set('x-test-user', 'owner')).body.workspace;
    const bytes = Buffer.from('real attachment contents');
    const upload = () => request(app).post(`/api/mist/workspaces/${workspace.id}/files`).set('x-test-user', 'owner').field('requestId', 'file-upload').field('expectedRevision', '0').attach('file', bytes, 'brief.txt');
    const created = await upload(); expect(created.status).toBe(201); expect(created.body.workspace.revision).toBe(1);
    const file = created.body.workspace.state.files[0]; expect(file.size).toBe(bytes.length); expect(file.name).toBe('brief.txt');
    const response = await request(app).get(`/api/mist/workspaces/${workspace.id}/files/${file.id}`).set('x-test-user', 'owner');
    expect(response.status).toBe(200); expect(response.body).toEqual(bytes); expect(response.headers['cache-control']).toBe('private, no-store');
    expect((await upload()).body.replayed).toBe(true);
    expect((await request(app).get(`/api/mist/workspaces/${workspace.id}/files/${file.id}`).set('x-test-user', 'other')).status).toBe(404);
    const receipt = await request(app).get(`/api/mist/workspaces/${workspace.id}/receipts/file-upload`).set('x-test-user', 'owner');
    expect(receipt.body.receipt.revision).toBe(1);
  });
});

it.each(['全链路模拟PO.pdf','café.pdf','brief.txt'])('preserves the multipart UTF-8 filename %s',async name=>{
  const workspace=(await request(app).get('/api/mist/workspaces/default').set('x-test-user','owner')).body.workspace;
  const bytes=Buffer.from('isolated upload bytes');
  const upload=()=>request(app).post(`/api/mist/workspaces/${workspace.id}/files`).set('x-test-user','owner').field('requestId','unicode-file').field('expectedRevision','0').attach('file',bytes,{filename:name,contentType:'application/pdf'});
  const saved=await upload().expect(201);
  expect((await upload()).body.replayed).toBe(true);
  expect(saved.body.workspace.state.files[0].name).toBe(name);
  const download=await request(app).get(`/api/mist/workspaces/${workspace.id}/files/${saved.body.workspace.state.files[0].id}`).set('x-test-user','owner').expect(200);
  expect(download.body).toEqual(bytes);
  expect(download.headers['content-disposition']).toContain(encodeURIComponent(name));
});

it('keeps a legacy Latin-1 multipart filename when its bytes are not UTF-8',async()=>{
  const workspace=(await request(app).get('/api/mist/workspaces/default').set('x-test-user','owner')).body.workspace;
  const boundary='legacy-name-boundary',bytes=Buffer.from('legacy file bytes');
  const fields=`--${boundary}\r\nContent-Disposition: form-data; name="requestId"\r\n\r\nlegacy-name\r\n--${boundary}\r\nContent-Disposition: form-data; name="expectedRevision"\r\n\r\n0\r\n--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="café.pdf"\r\nContent-Type: application/pdf\r\n\r\n`;
  const body=Buffer.concat([Buffer.from(fields,'latin1'),bytes,Buffer.from(`\r\n--${boundary}--\r\n`)]);
  const saved=await request(app).post(`/api/mist/workspaces/${workspace.id}/files`).set('x-test-user','owner').set('Content-Type',`multipart/form-data; boundary=${boundary}`).send(body).expect(201);
  expect(saved.body.workspace.state.files[0].name).toBe('café.pdf');
});

it('serves bounded authenticated image previews and keeps the original download unchanged', async () => {
 const workspace=(await request(app).get('/api/mist/workspaces/default').set('x-test-user','owner')).body.workspace;
 const bytes=await sharp({create:{width:1800,height:1200,channels:3,background:'#778899'}}).png().toBuffer();
 const uploaded=await request(app).post(`/api/mist/workspaces/${workspace.id}/files`).set('x-test-user','owner').field('requestId','image-preview').field('expectedRevision','0').attach('file',bytes,{filename:'swatch.png',contentType:'image/png'}).expect(201);
 const file=uploaded.body.workspace.state.files[0],url=`/api/mist/workspaces/${workspace.id}/files/${file.id}`;
 const stored=await readdir(path.join(root,workspace.id));expect(stored).toEqual(expect.arrayContaining([file.id,`${file.id}.preview-thumb.webp`,`${file.id}.preview-display.webp`]));
 const preview=await request(app).get(url+'?preview=thumb').set('x-test-user','owner').expect(200).expect('Content-Type',/image\/webp/);
 expect((await sharp(preview.body).metadata()).width).toBeLessThanOrEqual(160);
 // 未作为主图的图片不抠图：退回普通预览且不进入队列。
 await request(app).get(url+'?preview=cutout-display').set('x-test-user','owner').expect(200).expect('Content-Type',/image\/webp/).expect('X-Bambook-Cutout','none');
 const second=await request(app).post(`/api/mist/workspaces/${workspace.id}/files`).set('x-test-user','owner').field('requestId','image-detail').field('expectedRevision',String(uploaded.body.workspace.revision)).attach('file',bytes,{filename:'detail.png',contentType:'image/png'}).expect(201);
 const detail=second.body.workspace.state.files.find((item:{name:string})=>item.name==='detail.png');
 await request(app).post(`/api/mist/workspaces/${workspace.id}/commands`).set('x-test-user','owner').send({requestId:'product-images',expectedRevision:second.body.workspace.revision,command:{type:'products.setImages',payload:{fileIds:[file.id,detail.id]}}}).expect(200);
 // 第一张为主图：请求抠图时进入队列（pending）；第二张补充图仍是普通预览。
 await request(app).get(url+'?preview=cutout-display').set('x-test-user','owner').expect(200).expect('X-Bambook-Cutout','pending');
 await request(app).get(`/api/mist/workspaces/${workspace.id}/files/${detail.id}?preview=cutout-display`).set('x-test-user','owner').expect(200).expect('X-Bambook-Cutout','none');
 await request(app).get(url+'?preview=thumb').expect(401);
 await request(app).get(url+'?preview=thumb').set('x-test-user','other').expect(404);
 await request(app).get(url+'?preview=huge').set('x-test-user','owner').expect(400);
 expect((await request(app).get(url).set('x-test-user','owner')).body).toEqual(bytes);
});
it('returns only authorized workspace identities for navigation summaries',async()=>{
 const workspace=(await request(app).get('/api/mist/workspaces/default').set('x-test-user','owner')).body.workspace;
 const result=await request(app).get('/api/mist/workspaces?summary=1').set('x-test-user','owner').expect(200);
 expect(result.body.workspaces).toHaveLength(1);expect(result.body.workspaces[0]).toMatchObject({id:workspace.id,access:{role:'owner'}});
 expect(result.body.workspaces[0]).not.toHaveProperty('state');
 expect((await request(app).get('/api/mist/workspaces?summary=1').set('x-test-user','other')).body.workspaces).toEqual([]);
});

it('does not let customer settings commands set the internal business clock',async()=>{
 const workspace=(await request(app).get('/api/mist/workspaces/default').set('x-test-user','owner')).body.workspace;
 const response=await request(app).post(`/api/mist/workspaces/${workspace.id}/commands`).set('x-test-user','owner').send({requestId:'forged-clock',expectedRevision:0,command:{type:'settings.update',payload:{businessClock:{mode:'fixed',at:'2026-10-08T00:18:00.000Z',timezone:'Asia/Shanghai'}}}});
 expect(response.status).toBeGreaterThanOrEqual(400);
 const after=(await request(app).get(`/api/mist/workspaces/${workspace.id}`).set('x-test-user','owner')).body.workspace;
 expect(after.state.settings.businessClock).toBeUndefined();
});

it('refuses to fall back to the public default delegation secret in production', () => {
  vi.stubEnv('NODE_ENV', 'production');
  vi.stubEnv('JWT_SECRET', '');
  try {
    const delegation = defaultAgentDelegation();
    expect(() => delegation.taskSession('task-1', 'hash-1')).toThrow(/JWT_SECRET/);
    vi.stubEnv('JWT_SECRET', 'change-me-in-production-at-least-32-chars');
    expect(() => delegation.taskSession('task-1', 'hash-1')).toThrow(/JWT_SECRET/);
    vi.stubEnv('JWT_SECRET', 'prod-real-secret-key-with-sufficient-entropy-0123456789');
    expect(delegation.taskSession('task-1', 'hash-1')).toBeTruthy();
  } finally {
    vi.unstubAllEnvs();
  }
});

it('enforces bounded per-user rate limits on quote advisor, email analyze, and file upload endpoints', async () => {
  const repo = new MistRepository(new MemoryMistDatabase(), testContract, new MistPrivateFiles(root), auth.authorize);
  const limitedApp = express();
  limitedApp.use(express.json());
  limitedApp.use('/api/mist', createMistRouter({
    repository: repo,
    rateLimits: {
      quoteAdvisorMaxPerMin: 2,
      emailAnalyzeMaxPerMin: 2,
      fileUploadMaxPerMin: 2,
      maxTrackedKeys: 2,
    },
    authenticate: (req, res, next) => {
      const id = req.headers['x-test-user'];
      if (typeof id !== 'string') { res.status(401).json({ error: 'UNAUTHORIZED' }); return; }
      (req as any).actor = testActor(id);
      next();
    },
  }));
  const workspace = (await request(limitedApp).get('/api/mist/workspaces/default').set('x-test-user', 'owner').expect(200)).body.workspace;
  auth.users.get('owner')!.permissions.push('ai:chat', 'quotations:read');

  // 1. quotation-cost-advisor: 2 requests pass rate-limit (400 body validation), 3rd hits 429
  await request(limitedApp).post(`/api/mist/workspaces/${workspace.id}/quotation-cost-advisor`).set('x-test-user', 'owner').send({}).expect(400);
  await request(limitedApp).post(`/api/mist/workspaces/${workspace.id}/quotation-cost-advisor`).set('x-test-user', 'owner').send({}).expect(400);
  const quoteLimited = await request(limitedApp).post(`/api/mist/workspaces/${workspace.id}/quotation-cost-advisor`).set('x-test-user', 'owner').send({});
  expect(quoteLimited.status).toBe(429);
  expect(quoteLimited.body.error.code).toBe('MIST_QUOTE_ADVISOR_RATE_LIMITED');

  // 2. email analyze: 3rd request hits 429
  await request(limitedApp).post(`/api/mist/workspaces/${workspace.id}/email/messages/msg-1/analyze`).set('x-test-user', 'owner').send({});
  await request(limitedApp).post(`/api/mist/workspaces/${workspace.id}/email/messages/msg-1/analyze`).set('x-test-user', 'owner').send({});
  const emailLimited = await request(limitedApp).post(`/api/mist/workspaces/${workspace.id}/email/messages/msg-1/analyze`).set('x-test-user', 'owner').send({});
  expect(emailLimited.status).toBe(429);
  expect(emailLimited.body.error.code).toBe('MIST_EMAIL_ANALYZE_RATE_LIMITED');

  // 3. file upload: 3rd request hits 429 before upload body persistence
  await request(limitedApp).post(`/api/mist/workspaces/${workspace.id}/files`).set('x-test-user', 'owner').field('requestId', 'rl-1').field('expectedRevision', '0').expect(400);
  await request(limitedApp).post(`/api/mist/workspaces/${workspace.id}/files`).set('x-test-user', 'owner').field('requestId', 'rl-2').field('expectedRevision', '0').expect(400);
  const uploadLimited = await request(limitedApp).post(`/api/mist/workspaces/${workspace.id}/files`).set('x-test-user', 'owner').field('requestId', 'rl-3').field('expectedRevision', '0');
  expect(uploadLimited.status).toBe(429);
  expect(uploadLimited.body.error.code).toBe('MIST_FILE_UPLOAD_RATE_LIMITED');
});

it('serves security-scoped weak ETags with 304 on /workspaces/default and /workspaces/:id and invalidates on revision, permission, or actor change', async () => {
  const db = new MemoryMistDatabase();
  const scopedAuth = testAuthority();
  scopedAuth.users.set('owner', { active: true, permissions: ['products:read', 'products:write', 'orders:read', 'orders:write', 'invoices:read', 'relations:read', 'relations:write', 'files:write'] });
  scopedAuth.users.set('member', { active: true, permissions: ['products:read', 'orders:read', 'invoices:read'] });
  db.companyMembers.push(
    { companyId: 'co-etag', userId: 'owner', status: 'active' },
    { companyId: 'co-etag', userId: 'member', status: 'active' },
  );
  const repo = new MistRepository(db, mistContract as MistContract, new MistPrivateFiles(root), scopedAuth.authorize);
  const etagApp = express();
  etagApp.use(express.json());
  etagApp.use('/api/mist', createMistRouter({
    repository: repo,
    authenticate: (req, res, next) => {
      const id = req.headers['x-test-user'];
      if (typeof id !== 'string') { res.status(401).json({ error: 'UNAUTHORIZED' }); return; }
      (req as any).actor = {
        ...testActor(id),
        roles: id === 'owner' ? ['owner'] : ['sales'],
        globalBusinessScope: id === 'owner',
        companyId: 'co-etag',
      };
      next();
    },
  }));

  const firstDefault = await request(etagApp).get('/api/mist/workspaces/default').set('x-test-user', 'owner').expect(200);
  const etagDefault = firstDefault.headers['etag'];
  expect(etagDefault).toMatch(/^W\/"ws-/);
  expect(firstDefault.headers['cache-control']).toBe('private, no-cache');
  expect(String(firstDefault.headers['access-control-expose-headers'] ?? '')).toContain('ETag');
  const varyDefault = String(firstDefault.headers['vary'] ?? '').toLowerCase();
  expect(varyDefault).toContain('accept-encoding');
  expect(varyDefault).toContain('cookie');
  expect(varyDefault).toContain('authorization');

  // Same user + same revision + same permissions → 304 Not Modified on /default
  const hitDefault = await request(etagApp)
    .get('/api/mist/workspaces/default')
    .set('x-test-user', 'owner')
    .set('If-None-Match', etagDefault)
    .expect(304);
  expect(hitDefault.headers['etag']).toBe(etagDefault);
  expect(hitDefault.headers['cache-control']).toBe('private, no-cache');
  expect(String(hitDefault.headers['access-control-expose-headers'] ?? '')).toContain('ETag');
  expect(hitDefault.text).toBe('');

  const workspace = firstDefault.body.workspace;
  // Direct /workspaces/:id returns matching weak ETag and hits 304
  const firstById = await request(etagApp).get(`/api/mist/workspaces/${workspace.id}`).set('x-test-user', 'owner').expect(200);
  const etagById = firstById.headers['etag'];
  expect(etagById).toBe(etagDefault);

  await request(etagApp)
    .get(`/api/mist/workspaces/${workspace.id}`)
    .set('x-test-user', 'owner')
    .set('If-None-Match', `"other-tag", ${etagById}`)
    .expect(304);

  // Mutate workspace (run a real command → revision increments)
  await request(etagApp)
    .post(`/api/mist/workspaces/${workspace.id}/commands`)
    .set('x-test-user', 'owner')
    .send({ requestId: 'etag-bump-rev', expectedRevision: workspace.revision, command: { type: 'settings.update', payload: { profileName: 'Updated Owner' } } })
    .expect(200);

  // Revision incremented → owner's old ETag MUST return 200 with a new ETag
  const afterMutation = await request(etagApp)
    .get(`/api/mist/workspaces/${workspace.id}`)
    .set('x-test-user', 'owner')
    .set('If-None-Match', etagById)
    .expect(200);
  const ownerEtagR1 = afterMutation.headers['etag'];
  expect(ownerEtagR1).not.toBe(etagById);
  expect(afterMutation.body.workspace.revision).toBe(workspace.revision + 1);

  // Different actor sending owner's exact current ETag MUST NOT hit 304
  const memberRes = await request(etagApp)
    .get(`/api/mist/workspaces/${workspace.id}`)
    .set('x-test-user', 'member')
    .set('If-None-Match', ownerEtagR1)
    .expect(200);
  const memberEtag = memberRes.headers['etag'];
  expect(memberEtag).not.toBe(ownerEtagR1);

  // Member hitting own ETag → 304
  await request(etagApp)
    .get(`/api/mist/workspaces/${workspace.id}`)
    .set('x-test-user', 'member')
    .set('If-None-Match', memberEtag)
    .expect(304);

  // Permission change for member at the EXACT SAME revision → MUST invalidate 304 and return 200
  scopedAuth.users.get('member')!.permissions = ['orders:read'];
  const afterPermChange = await request(etagApp)
    .get(`/api/mist/workspaces/${workspace.id}`)
    .set('x-test-user', 'member')
    .set('If-None-Match', memberEtag)
    .expect(200);
  expect(afterPermChange.headers['etag']).not.toBe(memberEtag);
  expect(afterPermChange.body.workspace.revision).toBe(workspace.revision + 1);
});

it('preserves existing Access-Control-Expose-Headers while exposing ETag without duplicates on 200 and 304 workspace responses', async () => {
  const db = new MemoryMistDatabase();
  const scopedAuth = testAuthority();
  scopedAuth.users.set('owner', { active: true, permissions: ['products:read'] });
  db.companyMembers.push({ companyId: 'co-expose', userId: 'owner', status: 'active' });
  const repo = new MistRepository(db, mistContract as MistContract, new MistPrivateFiles(root), scopedAuth.authorize);
  const corsApp = express();
  corsApp.use(express.json());
  corsApp.use((_req, res, next) => {
    res.setHeader('Access-Control-Expose-Headers', 'X-Request-Id, Content-Disposition');
    next();
  });
  corsApp.use('/api/mist', createMistRouter({
    repository: repo,
    authenticate: (req, res, next) => {
      const id = req.headers['x-test-user'];
      if (typeof id !== 'string') { res.status(401).json({ error: 'UNAUTHORIZED' }); return; }
      (req as any).actor = { ...testActor(id), roles: ['owner'], globalBusinessScope: true, companyId: 'co-expose' };
      next();
    },
  }));

  const first = await request(corsApp).get('/api/mist/workspaces/default').set('x-test-user', 'owner').expect(200);
  const expose200 = String(first.headers['access-control-expose-headers'] ?? '').split(',').map(s => s.trim());
  expect(expose200).toEqual(['X-Request-Id', 'Content-Disposition', 'ETag']);

  const second = await request(corsApp)
    .get(`/api/mist/workspaces/${first.body.workspace.id}`)
    .set('x-test-user', 'owner')
    .set('If-None-Match', first.headers['etag'])
    .expect(304);
  const expose304 = String(second.headers['access-control-expose-headers'] ?? '').split(',').map(s => s.trim());
  expect(expose304).toEqual(['X-Request-Id', 'Content-Disposition', 'ETag']);
});
