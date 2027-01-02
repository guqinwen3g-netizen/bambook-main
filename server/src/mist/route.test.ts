import sharp from 'sharp';
import express from 'express';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it,vi } from 'vitest';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { attachmentDisposition, closeActiveStreams, createMistRouter, createSlidingWindowRateLimiter, defaultAgentDelegation, exactBody, getActiveStreamCount } from './route';
import { MistApiError } from './errors';
import { MAX_STREAM_BUFFER_CHARS, platformTaskStream } from './platformTaskStream';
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

describe('Wave 15 security rate limits, upload hot-path deduplication, and Content-Disposition hardening', () => {
  it('enforces sliding-window rate limits on MCP, mail send, and mail sync with Retry-After, 401-before-429, agentSessionId isolation, and 0-disable semantics', async () => {
    const repo = new MistRepository(new MemoryMistDatabase(), testContract, new MistPrivateFiles(root), auth.authorize);
    const mailMock = {
      send: vi.fn().mockResolvedValue({ workspace: { id: 'w' }, receipt: { requestId: 'r' }, send: { id: 's1' } }),
      retry: vi.fn().mockResolvedValue({ workspace: { id: 'w' }, receipt: { requestId: 'r' }, send: { id: 's1' } }),
      verify: vi.fn().mockResolvedValue({ workspace: { id: 'w' }, receipt: { requestId: 'r' }, send: { id: 's1', found: false } }),
      bindCredential: vi.fn().mockResolvedValue({ workspace: { id: 'w' }, receipt: { requestId: 'r' } }),
      disconnect: vi.fn().mockResolvedValue({ workspace: { id: 'w' }, receipt: { requestId: 'r' } }),
      sync: vi.fn().mockResolvedValue({ workspace: { id: 'w' }, receipt: { requestId: 'r' }, sync: { count: 0 } }),
    };
    const limitedApp = express();
    limitedApp.use(express.json());
    limitedApp.use('/api/mist', createMistRouter({
      repository: repo,
      mail: mailMock as any,
      rateLimits: {
        mcpMaxPerMin: 2,
        mailSendMaxPerMin: 2,
        mailSyncMaxPerMin: 2,
      },
      authenticate: (req, res, next) => {
        const id = req.headers['x-test-user'];
        if (typeof id !== 'string') { res.status(401).json({ error: 'UNAUTHORIZED' }); return; }
        const session = req.headers['x-test-agent-session'];
        (req as any).actor = typeof session === 'string'
          ? { ...testActor(id), actorKind: 'agent', agentSessionId: session, agentMode: 'read' }
          : testActor(id);
        next();
      },
    }));
    const workspace = (await request(limitedApp).get('/api/mist/workspaces/default').set('x-test-user', 'owner').expect(200)).body.workspace;

    // 401 must precede 429 and must not consume rate-limit quota
    for (let i = 0; i < 4; i++) {
      await request(limitedApp).post('/api/mist/mcp').send({ jsonrpc: '2.0', id: i, method: 'ping' }).expect(401);
    }

    // MCP rate limit by userId
    await request(limitedApp).post('/api/mist/mcp').set('x-test-user', 'owner').send({ jsonrpc: '2.0', id: 1, method: 'ping' }).expect(200);
    await request(limitedApp).post('/api/mist/mcp').set('x-test-user', 'owner').send({ jsonrpc: '2.0', id: 2, method: 'ping' }).expect(200);
    const mcpLimited = await request(limitedApp).post('/api/mist/mcp').set('x-test-user', 'owner').send({ jsonrpc: '2.0', id: 3, method: 'ping' });
    expect(mcpLimited.status).toBe(429);
    expect(mcpLimited.body.error.code).toBe('MIST_MCP_RATE_LIMITED');
    expect(Number(mcpLimited.headers['retry-after'])).toBeGreaterThan(0);

    // MCP rate limit isolates per agentSessionId independently from userId and other sessions
    await request(limitedApp).post('/api/mist/mcp').set('x-test-user', 'owner').set('x-test-agent-session', 'sess-a').send({ jsonrpc: '2.0', id: 4, method: 'ping' }).expect(200);
    await request(limitedApp).post('/api/mist/mcp').set('x-test-user', 'owner').set('x-test-agent-session', 'sess-a').send({ jsonrpc: '2.0', id: 5, method: 'ping' }).expect(200);
    const sessALimited = await request(limitedApp).post('/api/mist/mcp').set('x-test-user', 'owner').set('x-test-agent-session', 'sess-a').send({ jsonrpc: '2.0', id: 6, method: 'ping' });
    expect(sessALimited.status).toBe(429);
    await request(limitedApp).post('/api/mist/mcp').set('x-test-user', 'owner').set('x-test-agent-session', 'sess-b').send({ jsonrpc: '2.0', id: 7, method: 'ping' }).expect(200);

    // Mail send rate limit
    await request(limitedApp).post(`/api/mist/workspaces/${workspace.id}/email/sends`).set('x-test-user', 'owner').send({ requestKey: 'k1' }).expect(200);
    await request(limitedApp).post(`/api/mist/workspaces/${workspace.id}/email/sends`).set('x-test-user', 'owner').send({ requestKey: 'k2' }).expect(200);
    const sendLimited = await request(limitedApp).post(`/api/mist/workspaces/${workspace.id}/email/sends`).set('x-test-user', 'owner').send({ requestKey: 'k3' });
    expect(sendLimited.status).toBe(429);
    expect(sendLimited.body.error.code).toBe('MIST_MAIL_SEND_RATE_LIMITED');
    expect(Number(sendLimited.headers['retry-after'])).toBeGreaterThan(0);
    expect(mailMock.send).toHaveBeenCalledTimes(2);

    // Mail sync rate limit
    await request(limitedApp).post(`/api/mist/workspaces/${workspace.id}/email/accounts/acc-1/sync`).set('x-test-user', 'owner').send({}).expect(200);
    await request(limitedApp).post(`/api/mist/workspaces/${workspace.id}/email/accounts/acc-1/sync`).set('x-test-user', 'owner').send({}).expect(200);
    const syncLimited = await request(limitedApp).post(`/api/mist/workspaces/${workspace.id}/email/accounts/acc-1/sync`).set('x-test-user', 'owner').send({});
    expect(syncLimited.status).toBe(429);
    expect(syncLimited.body.error.code).toBe('MIST_MAIL_SYNC_RATE_LIMITED');
    expect(Number(syncLimited.headers['retry-after'])).toBeGreaterThan(0);
    expect(mailMock.sync).toHaveBeenCalledTimes(2);

    // Mail retry shares mailSendMaxPerMin quota (already exhausted by owner above -> 429; isolated user gets 200)
    const retryLimited = await request(limitedApp).post(`/api/mist/workspaces/${workspace.id}/email/sends/s1/retry`).set('x-test-user', 'owner').send({});
    expect(retryLimited.status).toBe(429);
    expect(retryLimited.body.error.code).toBe('MIST_MAIL_SEND_RATE_LIMITED');
    expect(mailMock.retry).not.toHaveBeenCalled();

    // Mail credential PUT/DELETE and verify share mailSyncMaxPerMin quota (already exhausted by owner -> 429)
    const bindLimited = await request(limitedApp).put(`/api/mist/workspaces/${workspace.id}/email/accounts/acc-1/credential`).set('x-test-user', 'owner').send({ password: 'p' });
    expect(bindLimited.status).toBe(429);
    expect(bindLimited.body.error.code).toBe('MIST_MAIL_SYNC_RATE_LIMITED');
    expect(mailMock.bindCredential).not.toHaveBeenCalled();

    const disconnectLimited = await request(limitedApp).delete(`/api/mist/workspaces/${workspace.id}/email/accounts/acc-1/credential`).set('x-test-user', 'owner');
    expect(disconnectLimited.status).toBe(429);
    expect(disconnectLimited.body.error.code).toBe('MIST_MAIL_SYNC_RATE_LIMITED');
    expect(mailMock.disconnect).not.toHaveBeenCalled();

    const verifyLimited = await request(limitedApp).post(`/api/mist/workspaces/${workspace.id}/email/sends/s1/verify`).set('x-test-user', 'owner').send({});
    expect(verifyLimited.status).toBe(429);
    expect(verifyLimited.body.error.code).toBe('MIST_MAIL_SYNC_RATE_LIMITED');
    expect(mailMock.verify).not.toHaveBeenCalled();

    // Distinct user has fresh quota on retry/credential/verify
    await request(limitedApp).post(`/api/mist/workspaces/${workspace.id}/email/sends/s1/retry`).set('x-test-user', 'other').send({}).expect(200);
    await request(limitedApp).put(`/api/mist/workspaces/${workspace.id}/email/accounts/acc-1/credential`).set('x-test-user', 'other').send({ password: 'p' }).expect(200);
    await request(limitedApp).post(`/api/mist/workspaces/${workspace.id}/email/sends/s1/verify`).set('x-test-user', 'other').send({}).expect(200);

    // 0 disables rate limiting without falling back to default limit
    const unlimitedApp = express();
    unlimitedApp.use(express.json());
    unlimitedApp.use('/api/mist', createMistRouter({
      repository: repo,
      mail: mailMock as any,
      rateLimits: { mcpMaxPerMin: 0, mailSendMaxPerMin: 0, mailSyncMaxPerMin: 0 },
      authenticate: (req, res, next) => {
        const id = req.headers['x-test-user'];
        if (typeof id !== 'string') { res.status(401).json({ error: 'UNAUTHORIZED' }); return; }
        (req as any).actor = testActor(id);
        next();
      },
    }));
    for (let i = 0; i < 4; i++) {
      await request(unlimitedApp).post('/api/mist/mcp').set('x-test-user', 'owner').send({ jsonrpc: '2.0', id: i, method: 'ping' }).expect(200);
      await request(unlimitedApp).post(`/api/mist/workspaces/${workspace.id}/email/sends`).set('x-test-user', 'owner').send({ requestKey: `u-${i}` }).expect(200);
      await request(unlimitedApp).post(`/api/mist/workspaces/${workspace.id}/email/accounts/acc-1/sync`).set('x-test-user', 'owner').send({}).expect(200);
    }
  });

  it('uses lightweight revisionOf instead of full get on file upload, runs rate limit before DB, and returns 401 before 429', async () => {
    const repo = new MistRepository(new MemoryMistDatabase(), testContract, new MistPrivateFiles(root), auth.authorize);
    const uploadApp = express();
    uploadApp.use(express.json());
    uploadApp.use('/api/mist', createMistRouter({
      repository: repo,
      rateLimits: { fileUploadMaxPerMin: 2 },
      authenticate: (req, res, next) => {
        const id = req.headers['x-test-user'];
        if (typeof id !== 'string') { res.status(401).json({ error: 'UNAUTHORIZED' }); return; }
        (req as any).actor = testActor(id);
        next();
      },
    }));
    const workspace = (await request(uploadApp).get('/api/mist/workspaces/default').set('x-test-user', 'owner').expect(200)).body.workspace;

    const getSpy = vi.spyOn(repo, 'get');
    const revSpy = vi.spyOn(repo, 'revisionOf');

    // Unauthenticated requests return 401 before rate limit or DB
    for (let i = 0; i < 3; i++) {
      await request(uploadApp).post(`/api/mist/workspaces/${workspace.id}/files`).field('requestId', `unauth-${i}`).field('expectedRevision', '0').expect(401);
    }
    expect(getSpy).not.toHaveBeenCalled();
    expect(revSpy).not.toHaveBeenCalled();

    // Non-member still gets 404 via revisionOf without calling get
    await request(uploadApp).post(`/api/mist/workspaces/${workspace.id}/files`).set('x-test-user', 'other').field('requestId', 'other-1').field('expectedRevision', '0').attach('file', Buffer.from('x'), 'a.txt').expect(404);
    expect(getSpy).not.toHaveBeenCalled();
    expect(revSpy).toHaveBeenCalledTimes(1);

    // Owner uploads succeed without calling repository.get
    await request(uploadApp).post(`/api/mist/workspaces/${workspace.id}/files`).set('x-test-user', 'owner').field('requestId', 'up-1').field('expectedRevision', '0').attach('file', Buffer.from('one'), 'one.txt').expect(201);
    await request(uploadApp).post(`/api/mist/workspaces/${workspace.id}/files`).set('x-test-user', 'owner').field('requestId', 'up-2').field('expectedRevision', '1').attach('file', Buffer.from('two'), 'two.txt').expect(201);
    expect(getSpy).not.toHaveBeenCalled();
    expect(revSpy).toHaveBeenCalledTimes(3);

    // 3rd owner upload hits 429 BEFORE calling revisionOf (protects DB from flood)
    const limited = await request(uploadApp).post(`/api/mist/workspaces/${workspace.id}/files`).set('x-test-user', 'owner').field('requestId', 'up-3').field('expectedRevision', '2').attach('file', Buffer.from('three'), 'three.txt');
    expect(limited.status).toBe(429);
    expect(limited.body.error.code).toBe('MIST_FILE_UPLOAD_RATE_LIMITED');
    expect(Number(limited.headers['retry-after'])).toBeGreaterThan(0);
    expect(getSpy).not.toHaveBeenCalled();
    expect(revSpy).toHaveBeenCalledTimes(3);
  });

  it('formats RFC 5987 + sanitized ASCII Content-Disposition consistently across all 5 download routes', async () => {
    // Pure helper edge cases
    expect(attachmentDisposition("O'Brien (v1) *final*.pdf")).toBe(
      `attachment; filename="O'Brien (v1) *final*.pdf"; filename*=UTF-8''O%27Brien%20%28v1%29%20%2Afinal%2A.pdf`,
    );
    expect(attachmentDisposition('报价单.pdf')).toBe(
      `attachment; filename="download.pdf"; filename*=UTF-8''${encodeURIComponent('报价单.pdf')}`,
    );
    expect(attachmentDisposition('🎉🔥.xlsx')).toBe(
      `attachment; filename="download.xlsx"; filename*=UTF-8''${encodeURIComponent('🎉🔥.xlsx')}`,
    );
    expect(attachmentDisposition('   \r\n\0  ')).toBe(
      `attachment; filename="download"; filename*=UTF-8''download`,
    );
    const injected = attachmentDisposition('evil"\r\n/..\\;name.txt');
    expect(injected).not.toMatch(/[\r\n\0]/);
    expect(injected).toMatch(/^attachment; filename="[^"\\/;\r\n]+"; filename\*=UTF-8''/);
    expect(injected).toContain('filename="evil_.._name.txt"');

    // End-to-end verification across all 5 download endpoints
    const repo = new MistRepository(new MemoryMistDatabase(), testContract, new MistPrivateFiles(root), auth.authorize);
    const trickyName = "合同 (2026) O'Brien's *样本* 🎉.pdf";
    const expectedHeader = attachmentDisposition(trickyName);
    const bytes = new Uint8Array(Buffer.from('%PDF-1.4\n'));
    vi.spyOn(repo, 'downloadTaskAttachment').mockResolvedValue({ file: { name: trickyName } as any, bytes });
    vi.spyOn(repo, 'reviewFile').mockResolvedValue({ file: { name: trickyName } as any, bytes });
    vi.spyOn(repo, 'previewCreditDocument').mockResolvedValue({ name: trickyName, sha256: 'abc', bytes } as any);
    vi.spyOn(repo, 'downloadCreditDocument').mockResolvedValue({ name: trickyName, sha256: 'def', bytes } as any);
    vi.spyOn(repo, 'download').mockResolvedValue({ file: { name: trickyName } as any, bytes, cutout: undefined } as any);

    const dlApp = express();
    dlApp.use('/api/mist', createMistRouter({
      repository: repo,
      authenticate: (req, res, next) => {
        const id = req.headers['x-test-user'];
        if (typeof id !== 'string') { res.status(401).json({ error: 'UNAUTHORIZED' }); return; }
        (req as any).actor = testActor(id);
        next();
      },
    }));

    const endpoints = [
      '/api/mist/workspaces/w1/agent-tasks/t1/attachments/f1',
      '/api/mist/reviews/w1/r1/files/f1',
      '/api/mist/workspaces/w1/credits/c1/versions/v1/preview.pdf',
      '/api/mist/workspaces/w1/credits/c1/versions/v1/document.pdf',
      '/api/mist/workspaces/w1/files/f1',
    ];
    for (const url of endpoints) {
      const res = await request(dlApp).get(url).set('x-test-user', 'owner').expect(200);
      expect(res.headers['content-disposition']).toBe(expectedHeader);
    }
  });
});

describe('Wave 22 SSE active stream tracking and graceful drain', () => {
  async function openSseConnection(
    server: http.Server,
    options: { method?: 'GET' | 'POST'; path: string; body?: string },
  ): Promise<{
    res: http.IncomingMessage;
    ended: Promise<string>;
    firstChunk: Promise<string>;
    abort: () => void;
  }> {
    const port = (server.address() as AddressInfo).port;
    return new Promise((resolve, reject) => {
      const req = http.request(
        {
          host: '127.0.0.1',
          port,
          method: options.method ?? 'GET',
          path: options.path,
          headers: {
            Accept: 'text/event-stream',
            'x-test-user': 'owner',
            ...(options.body ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(options.body) } : {}),
          },
        },
        (res) => {
          let buf = '';
          let gotFirst = false;
          let resolveFirst!: (chunk: string) => void;
          const firstChunk = new Promise<string>((r) => { resolveFirst = r; });
          const ended = new Promise<string>((r) => {
            res.on('data', (chunk) => {
              const str = chunk.toString('utf8');
              buf += str;
              if (!gotFirst) {
                gotFirst = true;
                resolveFirst(str);
              }
            });
            res.once('end', () => r(buf));
            res.once('close', () => r(buf));
          });
          resolve({ res, ended, firstChunk, abort: () => req.destroy() });
        },
      );
      req.once('error', reject);
      if (options.body) req.write(options.body);
      req.end();
    });
  }

  it('tracks active agent-task SSE streams and drains them immediately via closeActiveStreams and platformTaskStream.closeAll', async () => {
    const repo = new MistRepository(new MemoryMistDatabase(), testContract, new MistPrivateFiles(root), auth.authorize);
    vi.spyOn(repo, 'getAgentTask').mockResolvedValue({ id: 'task-1', state: 'running' } as any);

    const sseApp = express();
    sseApp.use(express.json());
    const router = createMistRouter({
      repository: repo,
      authenticate: (req, res, next) => {
        const id = req.headers['x-test-user'];
        if (typeof id !== 'string') { res.status(401).json({ error: 'UNAUTHORIZED' }); return; }
        (req as any).actor = testActor(id);
        next();
      },
    });
    sseApp.use('/api/mist', router);
    const server = await new Promise<http.Server>((resolve) => {
      const s = sseApp.listen(0, '127.0.0.1', () => resolve(s));
    });

    try {
      // 1) Drain via router.closeActiveStreams()
      const conn1 = await openSseConnection(server, { path: '/api/mist/workspaces/ws-1/agent-tasks/task-1/stream' });
      expect(conn1.res.statusCode).toBe(200);
      await conn1.firstChunk;
      expect(getActiveStreamCount()).toBe(1);

      const closedCount = router.closeActiveStreams();
      expect(closedCount).toBe(1);
      const body1 = await conn1.ended;
      // Graceful shutdown must NOT emit a synthetic `event: done` so clients can seamlessly reconnect
      expect(body1).not.toContain('event: done');
      expect(getActiveStreamCount()).toBe(0);

      // 2) Multi-connection + already-disconnected + idempotent repeated drain via platformTaskStream.closeAll()
      platformTaskStream.append('ws-1:task-1', 'partial');
      const conn2 = await openSseConnection(server, { path: '/api/mist/workspaces/ws-1/agent-tasks/task-1/stream' });
      const conn3 = await openSseConnection(server, { path: '/api/mist/workspaces/ws-1/agent-tasks/task-1/stream' });
      const connDropped = await openSseConnection(server, { path: '/api/mist/workspaces/ws-1/agent-tasks/task-1/stream' });
      expect(conn2.res.statusCode).toBe(200);
      expect(conn3.res.statusCode).toBe(200);
      expect(connDropped.res.statusCode).toBe(200);
      await Promise.all([conn2.firstChunk, conn3.firstChunk, connDropped.firstChunk]);
      expect(getActiveStreamCount()).toBe(3);

      // Client disconnects one stream early; active count must drop cleanly before shutdown
      connDropped.abort();
      await connDropped.ended;
      for (let i = 0; i < 40 && getActiveStreamCount() > 2; i += 1) {
        await new Promise((r) => setTimeout(r, 10));
      }
      expect(getActiveStreamCount()).toBe(2);

      expect(platformTaskStream.closeAll()).toBe(2);
      const [body2, body3] = await Promise.all([conn2.ended, conn3.ended]);
      expect(body2).toContain('partial');
      expect(body3).toContain('partial');
      expect(body2).not.toContain('event: done');
      expect(body3).not.toContain('event: done');
      expect(platformTaskStream.snapshot('ws-1:task-1')).toBe('');
      expect(getActiveStreamCount()).toBe(0);

      // Repeated calls must be idempotent and return 0 without errors
      expect(platformTaskStream.closeAll()).toBe(0);
      expect(router.closeActiveStreams()).toBe(0);
      expect(closeActiveStreams()).toBe(0);
      expect(getActiveStreamCount()).toBe(0);
    } finally {
      closeActiveStreams();
      platformTaskStream.closeAll();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it('W89 P1-1 emits reset on truncated stream reconnect and suppresses tail deltas until next reset/done', async () => {
    const repo = new MistRepository(new MemoryMistDatabase(), testContract, new MistPrivateFiles(root), auth.authorize);
    vi.spyOn(repo, 'getAgentTask').mockResolvedValue({ id: 'task-trunc', state: 'running' } as any);

    const sseApp = express();
    sseApp.use(express.json());
    sseApp.use('/api/mist', createMistRouter({
      repository: repo,
      authenticate: (req, res, next) => {
        const id = req.headers['x-test-user'];
        if (typeof id !== 'string') { res.status(401).json({ error: 'UNAUTHORIZED' }); return; }
        (req as any).actor = testActor(id);
        next();
      },
    }));
    const server = await new Promise<http.Server>((resolve) => {
      const s = sseApp.listen(0, '127.0.0.1', () => resolve(s));
    });

    const streamKey = 'ws-1:task-trunc';
    try {
      platformTaskStream.reset(streamKey);
      platformTaskStream.append(streamKey, 'A'.repeat(MAX_STREAM_BUFFER_CHARS));
      platformTaskStream.append(streamKey, 'TAIL_MISSING_MIDDLE');
      expect(platformTaskStream.isTruncated(streamKey)).toBe(true);

      const conn = await openSseConnection(server, { path: '/api/mist/workspaces/ws-1/agent-tasks/task-trunc/stream' });
      expect(conn.res.statusCode).toBe(200);
      await conn.firstChunk;

      // Wait briefly for subscription attach, then push tail delta (must be suppressed), then reset + fresh delta + done
      platformTaskStream.append(streamKey, 'SUPPRESSED_TAIL');
      platformTaskStream.reset(streamKey);
      platformTaskStream.append(streamKey, 'FRESH_CLEAN_START');
      platformTaskStream.complete(streamKey, 'succeeded');

      const body = await conn.ended;
      expect(body).toContain('event: reset');
      expect(body).not.toContain('TAIL_MISSING_MIDDLE');
      expect(body).not.toContain('SUPPRESSED_TAIL');
      expect(body).not.toContain('AAAAA');
      expect(body).toContain('FRESH_CLEAN_START');
      expect(body).toContain('event: done');
      expect(getActiveStreamCount()).toBe(0);
    } finally {
      closeActiveStreams();
      platformTaskStream.closeAll();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it('W89 P2-6 handles SSE backpressure by coalescing during drain wait and disconnecting stalled streams on timeout/overflow', async () => {
    const repo = new MistRepository(new MemoryMistDatabase(), testContract, new MistPrivateFiles(root), auth.authorize);
    let currentTaskState: any = { id: 'task-bp', state: 'running', version: 1, result: '' };
    vi.spyOn(repo, 'getAgentTask').mockImplementation(async () => currentTaskState);

    const router = createMistRouter({
      repository: repo,
      sseDrainTimeoutMs: 40,
      sseHeartbeatMs: 60_000,
      authenticate: (req, res, next) => {
        (req as any).actor = testActor(String(req.headers['x-test-user'] ?? 'owner'));
        next();
      },
    });

    const invokeStream = (mockRes: any) => {
      const req: any = Object.assign(new EventEmitter(), {
        method: 'GET',
        url: '/workspaces/ws-1/agent-tasks/task-bp/stream',
        originalUrl: '/api/mist/workspaces/ws-1/agent-tasks/task-bp/stream',
        path: '/workspaces/ws-1/agent-tasks/task-bp/stream',
        query: {},
        headers: { 'x-test-user': 'owner' },
        get: (name: string) => name.toLowerCase() === 'x-test-user' ? 'owner' : undefined,
      });
      return new Promise<void>((resolve) => {
        (router as any)(req, mockRes, () => resolve());
        setImmediate(resolve);
      });
    };

    const createMockRes = (shouldBackpressure: (chunk: string) => boolean) => {
      const writes: string[] = [];
      let destroyed = false;
      let ended = false;
      const socket = new EventEmitter() as any;
      socket.destroyed = false;
      const res: any = Object.assign(new EventEmitter(), {
        statusCode: 200,
        writableEnded: false,
        destroyed: false,
        closed: false,
        socket,
        status(code: number) { res.statusCode = code; return res; },
        setHeader() { return res; },
        flushHeaders() {},
        write(chunk: string) {
          writes.push(chunk);
          return !shouldBackpressure(chunk);
        },
        end() {
          if (ended || destroyed) return res;
          ended = true;
          res.writableEnded = true;
          res.closed = true;
          res.emit('finish');
          res.emit('close');
          return res;
        },
        destroy() {
          if (destroyed) return res;
          destroyed = true;
          res.destroyed = true;
          res.closed = true;
          socket.destroyed = true;
          res.emit('close');
          return res;
        },
      });
      return { res, writes, isDestroyed: () => destroyed, isEnded: () => ended };
    };

    const key = 'ws-1:task-bp';
    try {
      // Case 1: transient backpressure coalesces deltas & delivers pending done (with item) on drain
      currentTaskState = { id: 'task-bp', state: 'running', version: 1, result: '' };
      platformTaskStream.reset(key);
      let stall = true;
      const r1 = createMockRes(() => stall);
      await invokeStream(r1.res);
      expect(getActiveStreamCount()).toBe(1);
      expect(platformTaskStream.activeSubscriberCount(key)).toBe(1);
      // Initial keepalive triggered backpressure; subsequent writes must wait for drain
      expect(r1.writes.length).toBe(1);
      platformTaskStream.append(key, 'part1-');
      platformTaskStream.append(key, 'part2');
      currentTaskState = { id: 'task-bp', state: 'succeeded', version: 2, result: 'part1-part2' };
      platformTaskStream.complete(key, 'succeeded');
      await new Promise(r => setImmediate(r));
      expect(r1.writes.length).toBe(1);

      stall = false;
      r1.res.emit('drain');
      expect(r1.writes.some(w => w.includes('event: delta') && w.includes('part1-part2'))).toBe(true);
      expect(r1.writes.some(w => w.includes('event: done') && w.includes('"state":"succeeded"') && w.includes('"item":{'))).toBe(true);
      expect(r1.isEnded()).toBe(true);
      expect(getActiveStreamCount()).toBe(0);
      expect(platformTaskStream.activeSubscriberCount(key)).toBe(0);

      // Case 2: stalled connection with no drain disconnects on drain timeout and releases subscriptions
      currentTaskState = { id: 'task-bp', state: 'running', version: 1, result: '' };
      platformTaskStream.reset(key);
      const r2 = createMockRes(() => true);
      await invokeStream(r2.res);
      expect(getActiveStreamCount()).toBe(1);
      expect(platformTaskStream.activeSubscriberCount(key)).toBe(1);
      await new Promise(r => setTimeout(r, 80));
      expect(r2.isDestroyed()).toBe(true);
      expect(getActiveStreamCount()).toBe(0);
      expect(platformTaskStream.activeSubscriberCount(key)).toBe(0);

      // Case 3: sustained congestion exceeding MAX_STREAM_BUFFER_CHARS destroys connection immediately
      platformTaskStream.reset(key);
      const r3 = createMockRes(() => true);
      await invokeStream(r3.res);
      expect(getActiveStreamCount()).toBe(1);
      platformTaskStream.append(key, 'X'.repeat(MAX_STREAM_BUFFER_CHARS));
      expect(r3.isDestroyed()).toBe(false);
      platformTaskStream.append(key, 'Y');
      expect(r3.isDestroyed()).toBe(true);
      expect(getActiveStreamCount()).toBe(0);
      expect(platformTaskStream.activeSubscriberCount(key)).toBe(0);

      // Case 4: backpressured reset + delta + done ordering & second backpressure during flushPending
      platformTaskStream.reset(key);
      let writeCount = 0;
      const r4 = createMockRes(() => {
        writeCount += 1;
        // 1st write (initial keepalive) stalls; 2nd write (flushed reset) stalls AGAIN; 3rd+ succeed
        return writeCount <= 2;
      });
      await invokeStream(r4.res);
      expect(getActiveStreamCount()).toBe(1);
      platformTaskStream.append(key, 'STALE_BEFORE_RESET');
      platformTaskStream.reset(key);
      platformTaskStream.append(key, 'AFTER_RESET');
      currentTaskState = { id: 'task-bp', state: 'succeeded', version: 3, result: 'AFTER_RESET' };
      platformTaskStream.complete(key, 'succeeded');
      await new Promise(r => setImmediate(r));
      expect(r4.writes.length).toBe(1);

      // First drain flushes reset only, which triggers a second backpressure stall
      r4.res.emit('drain');
      expect(r4.writes.length).toBe(2);
      expect(r4.writes[1]).toContain('event: reset');
      expect(r4.isEnded()).toBe(false);
      expect(getActiveStreamCount()).toBe(1);

      // Second drain flushes delta (without STALE_BEFORE_RESET) and done, then closes cleanly
      r4.res.emit('drain');
      expect(r4.writes.some(w => w.includes('event: delta') && w.includes('AFTER_RESET') && !w.includes('STALE_BEFORE_RESET'))).toBe(true);
      expect(r4.writes.some(w => w.includes('event: done') && w.includes('"state":"succeeded"') && w.includes('"item":{'))).toBe(true);
      expect(r4.isEnded()).toBe(true);
      expect(getActiveStreamCount()).toBe(0);
      expect(platformTaskStream.activeSubscriberCount(key)).toBe(0);
    } finally {
      closeActiveStreams();
      platformTaskStream.closeAll();
    }
  });

  it('W97 reuses backpressure SSE writer in /assistant for drain coalescing, timeout destroy+abort, overflow destroy+abort, error flushing, and req aborted cleanup', async () => {
    auth.users.get('owner')!.permissions.push('ai:chat');
    const repo = new MistRepository(new MemoryMistDatabase(), mistContract as MistContract, new MistPrivateFiles(root), auth.authorize);

    type CompleteFn = NonNullable<Parameters<typeof createMistRouter>[0]['assistantDeps']>['complete'];
    let currentComplete: CompleteFn = async () => 'ok';
    const router = createMistRouter({
      repository: repo,
      sseDrainTimeoutMs: 40,
      sseHeartbeatMs: 25,
      authenticate: (req, _res, next) => {
        (req as any).actor = testActor(String(req.headers['x-test-user'] ?? 'owner'));
        next();
      },
      assistantDeps: {
        providers: () => [{ id: 'mock', label: 'Mock', baseUrl: 'http://127.0.0.1', apiKey: 'test', model: 'mock-model' }] as any,
        subscription: () => null,
        complete: (input) => currentComplete(input),
      },
    });
    const setupApp = express();
    setupApp.use('/api/mist', router);
    const ws = (await request(setupApp).get('/api/mist/workspaces/default').set('x-test-user', 'owner').expect(200)).body.workspace;

    const createMockRes = (shouldBackpressure: (chunk: string) => boolean) => {
      const writes: string[] = [];
      let destroyed = false;
      let ended = false;
      const socket = new EventEmitter() as any;
      socket.destroyed = false;
      const res: any = Object.assign(new EventEmitter(), {
        statusCode: 200,
        writableEnded: false,
        destroyed: false,
        closed: false,
        socket,
        status(code: number) { res.statusCode = code; return res; },
        setHeader() { return res; },
        flushHeaders() {},
        write(chunk: string) {
          writes.push(chunk);
          return !shouldBackpressure(chunk);
        },
        end() {
          if (ended || destroyed) return res;
          ended = true;
          res.writableEnded = true;
          res.closed = true;
          res.emit('finish');
          res.emit('close');
          return res;
        },
        destroy() {
          if (destroyed) return res;
          destroyed = true;
          res.destroyed = true;
          res.closed = true;
          socket.destroyed = true;
          res.emit('close');
          return res;
        },
      });
      return { res, writes, isDestroyed: () => destroyed, isEnded: () => ended };
    };

    const invokeAssistant = (mockRes: any) => {
      const req: any = Object.assign(new EventEmitter(), {
        method: 'POST',
        url: `/workspaces/${ws.id}/assistant`,
        originalUrl: `/api/mist/workspaces/${ws.id}/assistant`,
        path: `/workspaces/${ws.id}/assistant`,
        query: {},
        body: { message: 'hello' },
        aborted: false,
        headers: { 'x-test-user': 'owner', accept: 'text/event-stream' },
        get: (name: string) => {
          const lower = name.toLowerCase();
          if (lower === 'x-test-user') return 'owner';
          if (lower === 'accept') return 'text/event-stream';
          return undefined;
        },
      });
      const done = new Promise<void>((resolve) => {
        (router as any)(req, mockRes, () => resolve());
        setImmediate(resolve);
      });
      return { req, done };
    };

    try {
      // Case 1: transient backpressure coalesces deltas and flushes full done result on drain
      let stall = true;
      let resolveCase1Done!: () => void;
      const case1Done = new Promise<void>(resolve => { resolveCase1Done = resolve; });
      currentComplete = async (input) => {
        input.onDelta?.('A-');
        input.onDelta?.('B');
        queueMicrotask(() => resolveCase1Done());
        return 'final-answer';
      };
      const r1 = createMockRes(() => stall);
      await invokeAssistant(r1.res);
      await case1Done;
      await new Promise<void>(resolve => setImmediate(resolve));
      expect(r1.writes.length).toBe(1);
      expect(r1.writes[0]).toBe(': ok\n\n');
      expect(getActiveStreamCount()).toBe(1);
      stall = false;
      r1.res.emit('drain');
      expect(r1.writes.some(w => w.includes('event: delta') && w.includes('A-B'))).toBe(true);
      expect(r1.writes.some(w => w.includes('event: done') && w.includes('final-answer'))).toBe(true);
      expect(r1.isEnded()).toBe(true);
      expect(getActiveStreamCount()).toBe(0);

      // Case 1b: when done arrives while backpressured and pendingDelta + done exceeds MAX_STREAM_BUFFER_CHARS,
      // redundant pendingDelta is dropped and done is still delivered cleanly on drain
      let stallDrop = true;
      let resolveCase1bDone!: () => void;
      const case1bDone = new Promise<void>(resolve => { resolveCase1bDone = resolve; });
      currentComplete = async (input) => {
        input.onDelta?.('D'.repeat(MAX_STREAM_BUFFER_CHARS));
        queueMicrotask(() => resolveCase1bDone());
        return 'full-final-result';
      };
      const r1b = createMockRes(() => stallDrop);
      await invokeAssistant(r1b.res);
      await case1bDone;
      await new Promise<void>(resolve => setImmediate(resolve));
      expect(r1b.isDestroyed()).toBe(false);
      expect(getActiveStreamCount()).toBe(1);
      stallDrop = false;
      r1b.res.emit('drain');
      expect(r1b.writes.some(w => w.includes('event: done') && w.includes('full-final-result'))).toBe(true);
      expect(r1b.writes.some(w => w.includes('DDDDD'))).toBe(false);
      expect(r1b.isEnded()).toBe(true);
      expect(getActiveStreamCount()).toBe(0);

      // Case 2: stalled connection hits drain timeout -> destroys res, aborts controller, clears heartbeat & active count
      let timeoutSignal: AbortSignal | undefined;
      let resolveCase2Started!: () => void;
      const case2Started = new Promise<void>(resolve => { resolveCase2Started = resolve; });
      currentComplete = async (input) => {
        timeoutSignal = input.signal;
        resolveCase2Started();
        await new Promise<void>((resolve) => {
          if (input.signal?.aborted) { resolve(); return; }
          input.signal?.addEventListener('abort', () => resolve(), { once: true });
        });
        throw new Error('aborted');
      };
      const r2 = createMockRes(() => true);
      await invokeAssistant(r2.res);
      await case2Started;
      expect(getActiveStreamCount()).toBe(1);
      expect(timeoutSignal?.aborted).toBe(false);
      await new Promise<void>(resolve => {
        r2.res.once('close', () => resolve());
      });
      expect(r2.isDestroyed()).toBe(true);
      expect(timeoutSignal?.aborted).toBe(true);
      expect(getActiveStreamCount()).toBe(0);
      // Confirm heartbeat (: ping) does not write after destruction/backpressure
      expect(r2.writes.some(w => w.includes(': ping'))).toBe(false);
      await new Promise<void>(resolve => setImmediate(resolve));

      // Case 3: buffer overflow (> MAX_STREAM_BUFFER_CHARS) destroys res and aborts immediately
      // Keep assertions OUTSIDE currentComplete so try/catch in runMistAssistant cannot swallow them!
      let overflowSignal: AbortSignal | undefined;
      let resolveAfterFirstChunk!: () => void;
      const afterFirstChunk = new Promise<void>(resolve => { resolveAfterFirstChunk = resolve; });
      let releaseSecondChunk!: () => void;
      const secondChunkGate = new Promise<void>(resolve => { releaseSecondChunk = resolve; });
      currentComplete = async (input) => {
        overflowSignal = input.signal;
        input.onDelta?.('X'.repeat(MAX_STREAM_BUFFER_CHARS));
        resolveAfterFirstChunk();
        await secondChunkGate;
        input.onDelta?.('Y');
        throw new Error('aborted');
      };
      const r3 = createMockRes(() => true);
      await invokeAssistant(r3.res);
      await afterFirstChunk;
      expect(r3.isDestroyed()).toBe(false);
      expect(overflowSignal?.aborted).toBe(false);
      const r3Closed = new Promise<void>(resolve => { r3.res.once('close', () => resolve()); });
      releaseSecondChunk();
      await r3Closed;
      expect(r3.isDestroyed()).toBe(true);
      expect(overflowSignal?.aborted).toBe(true);
      expect(getActiveStreamCount()).toBe(0);
      await new Promise<void>(resolve => setImmediate(resolve));

      // Case 4: req 'aborted' destroys res, aborts controller, and cleans up listeners/timers
      let abortedSignal: AbortSignal | undefined;
      let releaseAborted!: () => void;
      const abortedStarted = new Promise<void>(resolve => { releaseAborted = resolve; });
      currentComplete = async (input) => {
        abortedSignal = input.signal;
        releaseAborted();
        await new Promise<void>((resolve) => {
          if (input.signal?.aborted) { resolve(); return; }
          input.signal?.addEventListener('abort', () => resolve(), { once: true });
        });
        throw new Error('aborted');
      };
      const r4 = createMockRes(() => false);
      const { req: req4 } = invokeAssistant(r4.res);
      await abortedStarted;
      expect(getActiveStreamCount()).toBe(1);
      expect(req4.listenerCount('aborted')).toBe(1);
      req4.emit('aborted');
      expect(r4.isDestroyed()).toBe(true);
      expect(abortedSignal?.aborted).toBe(true);
      expect(req4.listenerCount('aborted')).toBe(0);
      expect(getActiveStreamCount()).toBe(0);
      await new Promise<void>(resolve => setImmediate(resolve));

      // Case 5: error thrown while backpressured is queued and flushed cleanly on drain
      let stallErr = true;
      let resolveCase5Done!: () => void;
      const case5Done = new Promise<void>(resolve => { resolveCase5Done = resolve; });
      currentComplete = async () => {
        queueMicrotask(() => resolveCase5Done());
        throw new MistApiError('ASSISTANT_BUSY', '服务繁忙', 503);
      };
      const r5 = createMockRes(() => stallErr);
      await invokeAssistant(r5.res);
      await case5Done;
      await new Promise<void>(resolve => setImmediate(resolve));
      expect(r5.writes.length).toBe(1);
      expect(getActiveStreamCount()).toBe(1);
      stallErr = false;
      r5.res.emit('drain');
      expect(r5.writes.join('')).toContain('event: error');
      expect(r5.writes.join('')).toContain('ASSISTANT_BUSY');
      expect(r5.isEnded()).toBe(true);
      expect(getActiveStreamCount()).toBe(0);
    } finally {
      closeActiveStreams();
      platformTaskStream.closeAll();
    }
  });

  it('tracks active /assistant SSE streams, aborts in-flight assistant work on closeActiveStreams, and cleans up on finish', async () => {
    auth.users.get('owner')!.permissions.push('ai:chat');
    const repo = new MistRepository(new MemoryMistDatabase(), mistContract as MistContract, new MistPrivateFiles(root), auth.authorize);
    const owner = testActor('owner');

    let capturedSignal: AbortSignal | undefined;
    let releaseCall!: () => void;
    const callStarted = new Promise<void>((resolve) => {
      releaseCall = resolve;
    });

    const sseApp = express();
    sseApp.use(express.json());
    sseApp.use('/api/mist', createMistRouter({
      repository: repo,
      authenticate: (req, res, next) => {
        const id = req.headers['x-test-user'];
        if (typeof id !== 'string') { res.status(401).json({ error: 'UNAUTHORIZED' }); return; }
        (req as any).actor = testActor(id);
        next();
      },
      assistantDeps: {
        providers: () => [{ id: 'mock', label: 'Mock', baseUrl: 'http://127.0.0.1', apiKey: 'test', model: 'mock-model' }] as any,
        subscription: () => null,
        complete: async (input) => {
          capturedSignal = input.signal;
          input.onDelta?.('hello');
          releaseCall();
          await new Promise<void>((resolve) => {
            if (input.signal?.aborted) { resolve(); return; }
            input.signal?.addEventListener('abort', () => resolve(), { once: true });
          });
          throw new Error('aborted');
        },
      },
    }));

    const ws = (await request(sseApp).get('/api/mist/workspaces/default').set('x-test-user', owner.userId).expect(200)).body.workspace;

    const server = await new Promise<http.Server>((resolve) => {
      const s = sseApp.listen(0, '127.0.0.1', () => resolve(s));
    });

    try {
      const conn = await openSseConnection(server, {
        method: 'POST',
        path: `/api/mist/workspaces/${ws.id}/assistant`,
        body: JSON.stringify({ message: '帮我查一下订单' }),
      });
      expect(conn.res.statusCode).toBe(200);
      await callStarted;
      expect(getActiveStreamCount()).toBe(1);
      expect(capturedSignal?.aborted).toBe(false);

      expect(closeActiveStreams()).toBe(1);
      await conn.ended;
      expect(capturedSignal?.aborted).toBe(true);
      expect(getActiveStreamCount()).toBe(0);
    } finally {
      closeActiveStreams();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it('enforces assistant and quote-advisor rate limits BEFORE repository.getForAssistant so 429 performs zero DB/JSONB reads (P1-5)', async () => {
    const repo = new MistRepository(new MemoryMistDatabase(), mistContract as MistContract, new MistPrivateFiles(root), auth.authorize);
    auth.users.get('owner')!.permissions.push('ai:chat', 'quotations:read');
    const getForAssistantSpy = vi.spyOn(repo, 'getForAssistant');

    const limitedApp = express();
    limitedApp.use(express.json());
    limitedApp.use('/api/mist', createMistRouter({
      repository: repo,
      rateLimits: { assistantMaxPerMin: 1, quoteAdvisorMaxPerMin: 1 },
      assistantDeps: {
        providers: () => [{ id: 'mock', baseUrl: 'https://mock.invalid/v1', apiKey: 'test', model: 'mock' }],
        subscription: () => null,
        complete: async () => 'ok',
      },
      authenticate: (req, res, next) => {
        const id = req.headers['x-test-user'];
        if (typeof id !== 'string') { res.status(401).json({ error: 'UNAUTHORIZED' }); return; }
        (req as any).actor = testActor(id);
        next();
      },
    }));
    const ws = (await request(limitedApp).get('/api/mist/workspaces/default').set('x-test-user', 'owner').expect(200)).body.workspace;
    getForAssistantSpy.mockClear();

    // 1) /assistant: 真实业务提问第 1 次调一次 getForAssistant，第 2 次 429 零调用 getForAssistant
    await request(limitedApp).post(`/api/mist/workspaces/${ws.id}/assistant`).set('x-test-user', 'owner').send({ message: '查一下当前订单进度' }).expect(200);
    expect(getForAssistantSpy).toHaveBeenCalledTimes(1);
    const assistant429 = await request(limitedApp).post(`/api/mist/workspaces/${ws.id}/assistant`).set('x-test-user', 'owner').send({ message: 'flood' });
    expect(assistant429.status).toBe(429);
    expect(assistant429.body.error.code).toBe('MIST_ASSISTANT_RATE_LIMITED');
    expect(Number(assistant429.headers['retry-after'])).toBeGreaterThan(0);
    expect(getForAssistantSpy).toHaveBeenCalledTimes(1);

    // 2) /quotation-cost-advisor: 第 1 次调一次 getForAssistant（400 body 校验），第 2 次 429 零调用 getForAssistant
    await request(limitedApp).post(`/api/mist/workspaces/${ws.id}/quotation-cost-advisor`).set('x-test-user', 'owner').send({}).expect(400);
    expect(getForAssistantSpy).toHaveBeenCalledTimes(2);
    const advisor429 = await request(limitedApp).post(`/api/mist/workspaces/${ws.id}/quotation-cost-advisor`).set('x-test-user', 'owner').send({});
    expect(advisor429.status).toBe(429);
    expect(advisor429.body.error.code).toBe('MIST_QUOTE_ADVISOR_RATE_LIMITED');
    expect(Number(advisor429.headers['retry-after'])).toBeGreaterThan(0);
    expect(getForAssistantSpy).toHaveBeenCalledTimes(2);

    // 3) 401 依然优先于 429 且不消耗限流配额
    await request(limitedApp).post(`/api/mist/workspaces/${ws.id}/assistant`).send({ message: 'unauth' }).expect(401);
    await request(limitedApp).post(`/api/mist/workspaces/${ws.id}/quotation-cost-advisor`).send({}).expect(401);
  });

  it('rate-limits multipart uploads on /personal-agent/tasks before authorizePersonalTaskUpload and multer buffering while leaving JSON text tasks unaffected (P1-5)', async () => {
    const repo = new MistRepository(new MemoryMistDatabase(), testContract, new MistPrivateFiles(root), auth.authorize);
    const authUploadSpy = vi.spyOn(repo, 'authorizePersonalTaskUpload').mockResolvedValue(undefined as any);
    const assignTaskSpy = vi.spyOn(repo, 'assignPersonalAgentTask').mockResolvedValue({ id: 'task-1', state: 'queued' } as any);

    const limitedApp = express();
    limitedApp.use(express.json());
    limitedApp.use('/api/mist', createMistRouter({
      repository: repo,
      rateLimits: { fileUploadMaxPerMin: 2 },
      authenticate: (req, res, next) => {
        const id = req.headers['x-test-user'];
        if (typeof id !== 'string') { res.status(401).json({ error: 'UNAUTHORIZED' }); return; }
        (req as any).actor = testActor(id);
        next();
      },
    }));

    const taskPayload = JSON.stringify({ requestId: 'req-1', name: '核对附件', instructions: '读取附件内容' });

    // 前 2 次 multipart 上传放行
    await request(limitedApp)
      .post('/api/mist/workspaces/ws-1/personal-agent/tasks')
      .set('x-test-user', 'owner')
      .field('task', taskPayload)
      .attach('attachments', Buffer.from('hello'), 'a.txt')
      .expect(201);
    await request(limitedApp)
      .post('/api/mist/workspaces/ws-1/personal-agent/tasks')
      .set('x-test-user', 'owner')
      .field('task', taskPayload)
      .attach('attachments', Buffer.from('world'), 'b.txt')
      .expect(201);
    expect(authUploadSpy).toHaveBeenCalledTimes(2);
    expect(assignTaskSpy).toHaveBeenCalledTimes(2);

    // 第 3 次 multipart 上传在 authorizePersonalTaskUpload 与 multer 内存接收前即被 429 拦截
    const upload429 = await request(limitedApp)
      .post('/api/mist/workspaces/ws-1/personal-agent/tasks')
      .set('x-test-user', 'owner')
      .field('task', taskPayload)
      .attach('attachments', Buffer.from('blocked'), 'c.txt');
    expect(upload429.status).toBe(429);
    expect(upload429.body.error.code).toBe('MIST_FILE_UPLOAD_RATE_LIMITED');
    expect(Number(upload429.headers['retry-after'])).toBeGreaterThan(0);
    expect(authUploadSpy).toHaveBeenCalledTimes(2);
    expect(assignTaskSpy).toHaveBeenCalledTimes(2);

    // 纯文本 JSON 任务不受文件上传限流影响，仍可正常提交
    await request(limitedApp)
      .post('/api/mist/workspaces/ws-1/personal-agent/tasks')
      .set('x-test-user', 'owner')
      .send({ requestId: 'req-json-1', name: '纯文本任务', instructions: '帮我查一下订单' })
      .expect(201);
    expect(assignTaskSpy).toHaveBeenCalledTimes(3);
  });

  it('supports MCP initialize version negotiation bypass and authenticated DELETE /mcp 204 with rate-limit enforcement', async () => {
    const repo = new MistRepository(new MemoryMistDatabase(), testContract, new MistPrivateFiles(root), auth.authorize);
    const mcpApp = express();
    mcpApp.use(express.json());
    mcpApp.use('/api/mist', createMistRouter({
      repository: repo,
      // 按 batch 项数计费：init(1)+ping(1)+mixed(2)+mixed(2)+del(1)=7，下一请求应 429
      rateLimits: { mcpMaxPerMin: 7 },
      authenticate: (req, res, next) => {
        const id = req.headers['x-test-user'];
        if (typeof id !== 'string') { res.status(401).json({ error: 'UNAUTHORIZED' }); return; }
        (req as any).actor = testActor(id);
        next();
      },
    }));

    // 未认证 DELETE /mcp 返回 401
    await request(mcpApp).delete('/api/mist/mcp').expect(401);

    // initialize 携带更高版本头豁免前置硬拦截并回退协商版本
    const init = await request(mcpApp)
      .post('/api/mist/mcp')
      .set('x-test-user', 'owner')
      .set('MCP-Protocol-Version', '2025-11-25')
      .send({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-11-25' } })
      .expect(200);
    expect(init.body.result.protocolVersion).toBe('2025-06-18');

    // 非 initialize 携带不支持版本头仍返回 400
    await request(mcpApp)
      .post('/api/mist/mcp')
      .set('x-test-user', 'owner')
      .set('MCP-Protocol-Version', '2025-11-25')
      .send({ jsonrpc: '2.0', id: 2, method: 'ping' })
      .expect(400);

    // 混合 batch（initialize + 其他请求项）带不支持版本头不得借 initialize 豁免，须返回 400 MCP_PROTOCOL_UNSUPPORTED
    const mixedInitUnsupported = await request(mcpApp)
      .post('/api/mist/mcp')
      .set('x-test-user', 'owner')
      .set('MCP-Protocol-Version', '2099-01-01')
      .send([
        { jsonrpc: '2.0', id: 10, method: 'initialize', params: { protocolVersion: '2099-01-01' } },
        { jsonrpc: '2.0', id: 11, method: 'tools/call', params: { name: 'bambook_workspaces', arguments: {} } },
      ]);
    expect(mixedInitUnsupported.status).toBe(400);
    expect(mixedInitUnsupported.body.error.code).toBe('MCP_PROTOCOL_UNSUPPORTED');

    const mixedInitListUnsupported = await request(mcpApp)
      .post('/api/mist/mcp')
      .set('x-test-user', 'owner')
      .set('MCP-Protocol-Version', '2099-01-01')
      .send([
        { jsonrpc: '2.0', id: 12, method: 'initialize', params: { protocolVersion: '2099-01-01' } },
        { jsonrpc: '2.0', id: 13, method: 'tools/list' },
      ]);
    expect(mixedInitListUnsupported.status).toBe(400);
    expect(mixedInitListUnsupported.body.error.code).toBe('MCP_PROTOCOL_UNSUPPORTED');

    // 已认证 DELETE /mcp 返回 204 无 body
    const del = await request(mcpApp)
      .delete('/api/mist/mcp')
      .set('x-test-user', 'owner')
      .set('MCP-Protocol-Version', '2025-06-18')
      .expect(204);
    expect(del.text).toBe('');
    expect(del.headers['cache-control']).toBe('private, no-store');

    // 超出配额命中 MCP 限流 429
    const limited = await request(mcpApp).delete('/api/mist/mcp').set('x-test-user', 'owner');
    expect(limited.status).toBe(429);
    expect(limited.body.error.code).toBe('MIST_MCP_RATE_LIMITED');
  });

  it('prevents a bma1_ service key without ai:chat from bypassing authorizeAgentConnection by smuggling bambook_task in a mixed batch or non-tools/call', async () => {
    vi.stubEnv('MIST_LOCAL_WORKSPACE', '1');
    vi.stubEnv('NODE_ENV', 'test');
    try {
      const local = createMistLocalRuntime({ directory: path.join(root, 'bma-ai-chat-bypass') });
      await local.ready;
      let revokeAiChat = false;
      const baseAuthorize = local.authorize;
      local.authorize = async (db, prior, permission) => {
        if (revokeAiChat && permission === 'ai:chat') {
          const { MistApiError } = await import('./errors');
          throw new MistApiError('FORBIDDEN', '当前账号无助手使用权限', 403);
        }
        const current = await baseAuthorize(db, prior, permission);
        return revokeAiChat
          ? { ...current, permissions: (current.permissions ?? []).filter(scope => scope !== 'ai:chat') }
          : current;
      };
      const serverApp = createMistServer(undefined, { local, rateLimits: { mcpMaxPerMin: 0 } });
      const human = request.agent(serverApp);
      await human.get('/api/mist/session').expect(200);
      await human.post('/api/mist/session').send({ profileId: 'local-operator' }).expect(200);
      const workspace = (await human.get('/api/mist/workspaces/default').expect(200)).body.workspace;
      const identityId = '11111111-1111-4111-8111-111111111111';
      await human.post(`/api/mist/workspaces/${workspace.id}/agent-identities`).send({
        id: identityId,
        name: '值守助手',
        ownerId: 'local-operator',
        mode: 'operate',
      }).expect(201);
      const serviceKey = (await human.post(`/api/mist/workspaces/${workspace.id}/agent-identities/${identityId}/issue`).send({
        requestId: 'issue-bma-bypass-test',
        version: 1,
      }).expect(200)).body.token as string;
      expect(serviceKey.startsWith('bma1_')).toBe(true);

      // 撤销责任人 ai:chat 权限后，持旧 bma1_ 密钥尝试以下 3 种夹带方式均必须被 403 拦截：
      revokeAiChat = true;

      // 1) 通知夹带 params.name="bambook_task" + bambook_workspaces
      await request(serverApp)
        .post('/api/mist/mcp')
        .set('x-bambook-agent-key', serviceKey)
        .send([
          { jsonrpc: '2.0', method: 'notifications/initialized', params: { name: 'bambook_task' } },
          { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'bambook_workspaces', arguments: {} } },
        ])
        .expect(403);

      // 2) 合法 bambook_task + bambook_query 混合 batch
      await request(serverApp)
        .post('/api/mist/mcp')
        .set('x-bambook-agent-key', serviceKey)
        .send([
          { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'bambook_task', arguments: { workspaceId: workspace.id, taskId: 'missing', action: 'status' } } },
          { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'bambook_query', arguments: { workspaceId: workspace.id, type: 'order' } } },
        ])
        .expect(403);

      // 3) 单条非 tools/call 携带 params.name="bambook_task"
      await request(serverApp)
        .post('/api/mist/mcp')
        .set('x-bambook-agent-key', serviceKey)
        .send({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: { name: 'bambook_task' } })
        .expect(403);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('Wave 63-Fix-1 P1-2: caps concurrent memoryStorage uploads globally and per user with 429 and releases slots', async () => {
    const repo = new MistRepository(new MemoryMistDatabase(), testContract, new MistPrivateFiles(root), auth.authorize);
    const gate = Promise.withResolvers<void>();
    const uploadStarted = Promise.withResolvers<void>();
    const origUpload = repo.upload.bind(repo);
    vi.spyOn(repo, 'upload').mockImplementation(async (...args) => {
      uploadStarted.resolve();
      await gate.promise;
      return origUpload(...args);
    });
    const app = express();
    app.use(express.json());
    app.use('/api/mist', createMistRouter({
      repository: repo,
      rateLimits: { uploadMaxConcurrentPerUser: 1, uploadMaxConcurrentGlobal: 2, fileUploadMaxPerMin: 20 },
      authenticate: (req, _res, next) => {
        (req as any).actor = testActor(String(req.headers['x-test-user'] || 'owner'));
        next();
      },
    }));
    const ws = (await request(app).get('/api/mist/workspaces/default').set('x-test-user', 'owner').expect(200)).body.workspace;

    const first = request(app)
      .post(`/api/mist/workspaces/${ws.id}/files`)
      .set('x-test-user', 'owner')
      .field('requestId', 'up-1')
      .field('expectedRevision', String(ws.revision))
      .attach('file', Buffer.from('hello'), 'a.txt');
    const firstPromise = first.then(res => res);
    await uploadStarted.promise;

    const saturated = await request(app)
      .post(`/api/mist/workspaces/${ws.id}/files`)
      .set('x-test-user', 'owner')
      .field('requestId', 'up-2')
      .field('expectedRevision', String(ws.revision))
      .attach('file', Buffer.from('hello'), 'b.txt');
    expect(saturated.status).toBe(429);
    expect(saturated.body.error.code).toBe('MIST_UPLOAD_BUSY');
    expect(Number(saturated.headers['retry-after'])).toBeGreaterThan(0);

    gate.resolve();
    expect((await firstPromise).status).toBe(201);

    // Slot is released after response completes
    const after = await request(app)
      .post(`/api/mist/workspaces/${ws.id}/files`)
      .set('x-test-user', 'owner')
      .field('requestId', 'up-3')
      .field('expectedRevision', String(ws.revision + 1))
      .attach('file', Buffer.from('world'), 'c.txt');
    expect(after.status).toBe(201);
  });

  it('Wave 63-Fix-1 P1-3/P1-4/P2-9: enforces pre-auth host guard, userId MCP cap, read/voice rate limits, voice per-user lock, bmc1_ params/batch guards, and safe RangeError', async () => {
    const mockVoice = {
      status: () => ({ configured: true }),
      issue: vi.fn(async () => ({ id: 'v1', ticket: 't'.repeat(43), expiresIn: 30 })),
      stopCalls: vi.fn(),
    };
    const resolveAgentTaskControl = vi.fn(async () => ({
      userId: 'u-ctrl',
      actorKind: 'agent',
      agentSessionId: 'ctrl-sess',
      agentMode: 'read',
      roles: [],
      permissions: ['*'],
      departmentIds: [],
      authorizationLoaded: true,
      agentTaskControlLease: { taskId: 'task-1', workspaceId: 'ws-1', hash: 'h'.repeat(64) },
    }));
    const pulseTaskSession = vi.fn(async () => undefined);
    const authorizeTaskControlConnection = vi.fn(async () => undefined);
    const resolveAgentServiceKey = vi.fn(async () => ({
      userId: 'u-svc',
      actorKind: 'agent',
      agentSessionId: 'svc-sess',
      agentMode: 'read',
      roles: [],
      permissions: ['*'],
      departmentIds: [],
      authorizationLoaded: true,
    }));
    const authorizeAgentConnection = vi.fn(async () => undefined);
    const authorizeAgentTaskConnection = vi.fn(async () => undefined);
    const mockRepo: any = {
      resolveAgentTaskControl,
      authorizeTaskControlConnection,
      pulseTaskSession,
      taskSessionActor: vi.fn(),
      resolveAgentServiceKey,
      authorizeAgentConnection,
      authorizeAgentTaskConnection,
      authorizePersonalAgentVoice: vi.fn(async () => undefined),
      platformTaskCapabilities: vi.fn(async () => ({ platformAvailable: true })),
      getForAgent: vi.fn(async () => ({ workspace: { id: 'ws-1', name: '模拟公司', revision: 1, state: { orders: [], customers: [], market: { suppliers: [] } } }, actor: testActor('owner') })),
      recordAgentTaskRead: vi.fn(async () => undefined),
      fileText: vi.fn(async () => { throw new RangeError('INTERNAL_BUFFER_OFFSET_LEAK'); }),
    };
    const delegation = {
      hydrateServiceActor: async (a: any) => a,
      verifyTaskSession: () => 'worker-1',
      taskSession: () => 'bms1_valid',
      makeTaskCredential: () => 'bmt1_x',
    };
    const app = express();
    app.use(express.json());
    app.use('/api/mist', createMistRouter({
      repository: mockRepo,
      voice: mockVoice as any,
      delegation: delegation as any,
      rateLimits: { mcpMaxPerMin: 2, mcpUserMaxPerMin: 3, agentReadMaxPerMin: 1, voiceSessionMaxPerMin: 1 },
      authenticate: (req, _res, next) => {
        const userId = String(req.headers['x-test-user'] || 'owner');
        const session = req.headers['x-test-agent-session'];
        const platformOnly = req.headers['x-test-platform-only'] === '1';
        (req as any).actor = platformOnly
          ? { userId, roles: [], permissions: [], departmentIds: [], authorizationLoaded: true, platformOnly: true }
          : typeof session === 'string'
            ? { ...testActor(userId), actorKind: 'agent', agentSessionId: session, agentMode: 'read' }
            : testActor(userId);
        next();
      },
      prisma: {
        userAccount: { findUnique: async () => ({ platformRole: 'platform_admin', status: 'active', deletedAt: null }) },
        auditLog: { create: async () => ({}) },
      },
      platformProviders: { list: () => [] } as any,
    }));

    // 1. Pre-auth host guard stops cross-entry bmc1_ requests before DB calls
    const blockedHost = await request(app)
      .post('/api/mist/mcp')
      .set('Host', 'bambook-admin.sylway.cloud')
      .set('x-bambook-task-control', 'bmc1_dummy_token_value')
      .send({ jsonrpc: '2.0', id: 1, method: 'ping' });
    expect(blockedHost.status).toBe(403);
    expect(resolveAgentTaskControl).not.toHaveBeenCalled();
    expect(pulseTaskSession).not.toHaveBeenCalled();

    // Platform admin can still access /ai/platform-model on platform host
    const adminAllowed = await request(app)
      .get('/api/mist/ai/platform-model')
      .set('Host', 'bambook-admin.sylway.cloud')
      .set('Origin', 'https://bambook-admin.sylway.cloud')
      .set('x-test-platform-only', '1');
    expect(adminAllowed.status).toBe(200);

    // 2. bmc1_ oversized batch rejected with -32600 before pulseTaskSession DB write
    const oversizedCtrl = await request(app)
      .post('/api/mist/mcp')
      .set('x-bambook-task-control', 'bmc1_dummy_token_value')
      .set('Mcp-Session-Id', 'bms1_valid')
      .send(Array.from({ length: 33 }, (_, i) => ({ jsonrpc: '2.0', id: i + 1, method: 'ping' })));
    expect(oversizedCtrl.status).toBe(200);
    expect(oversizedCtrl.body).toMatchObject({ jsonrpc: '2.0', id: null, error: { code: -32600 } });
    expect(pulseTaskSession).not.toHaveBeenCalled();

    // 3. bma1_ oversized batch rejected with -32600 without falling into wrong authorizeAgentConnection path
    const oversizedSvc = await request(app)
      .post('/api/mist/mcp')
      .set('x-bambook-agent-key', 'bma1_dummy_token_value')
      .send(Array.from({ length: 33 }, (_, i) => ({ jsonrpc: '2.0', id: i + 1, method: 'tools/call', params: { name: 'bambook_task', arguments: {} } })));
    expect(oversizedSvc.status).toBe(200);
    expect(oversizedSvc.body).toMatchObject({ jsonrpc: '2.0', id: null, error: { code: -32600 } });
    expect(authorizeAgentConnection).not.toHaveBeenCalled();

    // 4. bmc1_ missing/null params returns 400 INVALID_INPUT (never 500 TypeError)
    const nullParams = await request(app)
      .post('/api/mist/mcp')
      .set('x-bambook-task-control', 'bmc1_dummy_token_value')
      .set('Mcp-Session-Id', 'bms1_valid')
      .send({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: null });
    expect(nullParams.status).toBe(400);
    expect(nullParams.body.error.code).toBe('INVALID_INPUT');

    // 5. bmc1_ cannot mix bambook_task(finish) with business read calls
    const mixedFinish = await request(app)
      .post('/api/mist/mcp')
      .set('x-bambook-task-control', 'bmc1_dummy_token_value')
      .set('Mcp-Session-Id', 'bms1_valid')
      .send([
        { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'bambook_query', arguments: { type: 'order' } } },
        { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'bambook_task', arguments: { action: 'finish', requestId: 'fin-1', outcome: 'succeeded', result: 'ok' } } },
      ]);
    expect(mixedFinish.status).toBe(400);
    expect(mixedFinish.body.error.code).toBe('INVALID_INPUT');
    expect(mockRepo.taskSessionActor).not.toHaveBeenCalled();

    // 6. POST /mcp userId rate limit stops session rotation bypass; GET /mcp is rate-limited
    await request(app).post('/api/mist/mcp').set('x-test-user', 'rotator').set('x-test-agent-session', 's1').send({ jsonrpc: '2.0', id: 1, method: 'ping' }).expect(200);
    await request(app).post('/api/mist/mcp').set('x-test-user', 'rotator').set('x-test-agent-session', 's2').send({ jsonrpc: '2.0', id: 2, method: 'ping' }).expect(200);
    await request(app).post('/api/mist/mcp').set('x-test-user', 'rotator').set('x-test-agent-session', 's3').send({ jsonrpc: '2.0', id: 3, method: 'ping' }).expect(200);
    const rotated = await request(app).post('/api/mist/mcp').set('x-test-user', 'rotator').set('x-test-agent-session', 's4').send({ jsonrpc: '2.0', id: 4, method: 'ping' });
    expect(rotated.status).toBe(429);
    const getLimited = await request(app).get('/api/mist/mcp').set('x-test-user', 'rotator').set('x-test-agent-session', 's5');
    expect(getLimited.status).toBe(429);

    // 7. /agent/files/:fileId/text hides arbitrary RangeError message (sanitized 500) and rate-limits /agent/query
    const badRange = await request(app).get('/api/mist/workspaces/ws-1/agent/files/f-1/text').set('x-test-user', 'reader');
    expect(badRange.status).toBe(500);
    expect(JSON.stringify(badRange.body)).not.toContain('INTERNAL_BUFFER_OFFSET_LEAK');
    const queryLimited = await request(app).get('/api/mist/workspaces/ws-1/agent/query').set('x-test-user', 'reader');
    expect(queryLimited.status).toBe(429);
    expect(queryLimited.body.error.code).toBe('MIST_AGENT_READ_RATE_LIMITED');

    // 8. Voice session binds owner=userId (across workspaces), rate-limits, and blocks loopback in production
    await request(app).post('/api/mist/workspaces/ws-a/voice/sessions').set('x-test-user', 'speaker').set('Host', '127.0.0.1').set('Origin', 'http://127.0.0.1').send({}).expect(201);
    expect(mockVoice.issue.mock.calls[0][0].owner).toBe('speaker');
    const voiceLimited = await request(app).post('/api/mist/workspaces/ws-b/voice/sessions').set('x-test-user', 'speaker').set('Host', '127.0.0.1').set('Origin', 'http://127.0.0.1').send({});
    expect(voiceLimited.status).toBe(429);
    expect(voiceLimited.body.error.code).toBe('MIST_VOICE_RATE_LIMITED');

    const prevEnv = process.env.NODE_ENV;
    process.env.NODE_ENV = 'production';
    try {
      const prodLoopback = await request(app).post('/api/mist/workspaces/ws-a/voice/sessions').set('x-test-user', 'prod-speaker').set('Host', '127.0.0.1').set('Origin', 'http://127.0.0.1').send({});
      expect(prodLoopback.status).toBe(403);
    } finally {
      process.env.NODE_ENV = prevEnv;
    }
  });

  it('W69-Fix-B P1-5: charges MCP rate limit by batch weight so a 32-item batch cannot amplify quota 32x', async () => {
    const app = express();
    app.use(express.json());
    app.use('/api/mist', createMistRouter({
      repository: {
        list: async () => [],
      } as any,
      rateLimits: { mcpMaxPerMin: 35, mcpUserMaxPerMin: 35 },
      authenticate: (req, _res, next) => {
        (req as any).actor = testActor(String(req.headers['x-test-user'] || 'batch-user'));
        next();
      },
    }));
    const batch32 = Array.from({ length: 32 }, (_, i) => ({ jsonrpc: '2.0', id: i + 1, method: 'ping' }));
    await request(app).post('/api/mist/mcp').set('x-test-user', 'batch-a').send(batch32).expect(200);
    // 已消耗 32/35，再来 4 项 batch（合计 36 > 35）必须直接返回 429
    const blocked4 = await request(app)
      .post('/api/mist/mcp')
      .set('x-test-user', 'batch-a')
      .send(Array.from({ length: 4 }, (_, i) => ({ jsonrpc: '2.0', id: 100 + i, method: 'ping' })));
    expect(blocked4.status).toBe(429);
    expect(blocked4.body.error.code).toBe('MIST_MCP_RATE_LIMITED');
    // 剩余 3 额度仍允许单条 ping，第 4 条被限流
    for (let i = 0; i < 3; i++) {
      await request(app).post('/api/mist/mcp').set('x-test-user', 'batch-a').send({ jsonrpc: '2.0', id: 200 + i, method: 'ping' }).expect(200);
    }
    const blockedSingle = await request(app).post('/api/mist/mcp').set('x-test-user', 'batch-a').send({ jsonrpc: '2.0', id: 300, method: 'ping' });
    expect(blockedSingle.status).toBe(429);
    expect(blockedSingle.body.error.code).toBe('MIST_MCP_RATE_LIMITED');
  });

  it('W82-Fix-A P1-1: does not leak upload concurrency slots when client disconnects during async upload auth', async () => {
    const authFilesGate = Promise.withResolvers<void>();
    const authTaskGate = Promise.withResolvers<void>();
    let releaseFilesAuth = false;
    let releaseTaskAuth = false;
    const app = express();
    app.use('/api/mist', createMistRouter({
      repository: {
        revisionOf: async () => {
          if (!releaseFilesAuth) await authFilesGate.promise;
          return 1;
        },
        authorizePersonalTaskUpload: async () => {
          if (!releaseTaskAuth) await authTaskGate.promise;
        },
        upload: async () => ({ file: { id: 'f-1' }, revision: 2 }),
        assignPersonalAgentTask: async () => ({ id: 't-1' }),
      } as any,
      rateLimits: { uploadMaxConcurrentGlobal: 1, uploadMaxConcurrentPerUser: 1 },
      authenticate: (req, _res, next) => {
        (req as any).actor = testActor('u-upload');
        next();
      },
    }));

    const server = await new Promise<import('node:http').Server>(resolve => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });
    const addr = server.address() as import('node:net').AddressInfo;
    const http = await import('node:http');
    const abortDuringAuth = (urlPath: string) => new Promise<void>(resolve => {
      const req = http.request({
        host: '127.0.0.1',
        port: addr.port,
        path: urlPath,
        method: 'POST',
        headers: { 'content-type': 'multipart/form-data; boundary=----b' },
      });
      req.on('error', () => resolve());
      req.write('------b\r\n');
      setTimeout(() => { req.destroy(); resolve(); }, 30);
    });
    try {
      await abortDuringAuth('/api/mist/workspaces/ws-1/files');
      releaseFilesAuth = true;
      authFilesGate.resolve();
      await new Promise(r => setTimeout(r, 30));

      await abortDuringAuth('/api/mist/workspaces/ws-1/personal-agent/tasks');
      releaseTaskAuth = true;
      authTaskGate.resolve();
      await new Promise(r => setTimeout(r, 30));

      const okFile = await request(app)
        .post('/api/mist/workspaces/ws-1/files')
        .field('requestId', 'req-1')
        .field('expectedRevision', '1')
        .attach('file', Buffer.from('hello'), 'a.txt');
      expect(okFile.status).toBe(201);

      const okTask = await request(app)
        .post('/api/mist/workspaces/ws-1/personal-agent/tasks')
        .field('task', JSON.stringify({ requestId: 't-req-1', name: 'T', instructions: 'I' }))
        .attach('attachments', Buffer.from('hello'), 'a.txt');
      expect(okTask.status).toBe(201);
    } finally {
      await new Promise<void>(resolve => server.close(() => resolve()));
    }
  });

  it('W118 R2 applies live DB auth view to x-bambook-delegation and controlKey mixed [tools/call, tools/list] batches', async () => {
    let liveDelegationAuth = {
      roles: [],
      permissions: ['ai:chat', 'orders:read'],
      departmentIds: [],
      authorizationLoaded: true as const,
    };
    const placeholderActor = (extra: Record<string, unknown>) => ({
      userId: 'u-prod',
      roles: [],
      permissions: [],
      departmentIds: [],
      authorizationLoaded: true as const,
      actorKind: 'agent' as const,
      agentSessionId: 'sess-prod',
      agentMode: 'read' as const,
      permissionCeiling: ['*'],
      ...extra,
    });
    const mockRepo: any = {
      authorizeAgentConnection: vi.fn(async () => ({ ...liveDelegationAuth })),
      resolveAgentTaskControl: vi.fn(async () =>
        placeholderActor({ agentTaskControlLease: { taskId: 'task-1', workspaceId: 'ws-1', hash: 'h'.repeat(64) } }),
      ),
      authorizeTaskControlConnection: vi.fn(async () => ({
        roles: [],
        permissions: ['ai:chat', 'orders:read'],
        departmentIds: [],
        authorizationLoaded: true as const,
      })),
      taskSessionActor: vi.fn(async () =>
        placeholderActor({
          agentTaskLease: { workspaceId: 'ws-1', taskId: 'task-1', runId: 'run-1', grantHash: 'g'.repeat(64), serviceLease: {} },
        }),
      ),
      reserveAgentTaskRequest: vi.fn(async () => true),
      recordAgentTaskRead: vi.fn(async () => undefined),
      pulseTaskSession: vi.fn(async () => undefined),
      getForAgent: vi.fn(async () => ({
        workspace: { id: 'ws-1', name: '模拟公司', revision: 1, state: { orders: [] } },
        actor: { userId: 'u-prod', roles: [], permissions: ['ai:chat', 'orders:read'], authorizationLoaded: true },
      })),
    };
    const delegation = {
      // Simulate production defaultAgentDelegation().resolve returning placeholder empty roles/permissions
      authenticate: vi.fn(async (_header: string, check: (actor: any) => Promise<void>) => {
        const actor = placeholderActor({ agentWorkspaceId: 'ws-1', agentLease: { v: 2 } });
        await check(actor);
        return actor;
      }),
      hydrateServiceActor: async (a: any) => ({ ...placeholderActor({}), ...a, roles: [], permissions: [], authorizationLoaded: true }),
      verifyTaskSession: () => 'worker-1',
      makeTaskCredential: () => 'bmt1_x',
    };
    const app = express();
    app.use(express.json());
    app.use('/api/mist', createMistRouter({
      repository: mockRepo,
      delegation: delegation as any,
      authenticate: (_req, _res, next) => next(),
    }));

    // 1. Authorized x-bambook-delegation sees orders tools even when resolve returned placeholder empty permissions
    const allowedRes = await request(app)
      .post('/api/mist/mcp')
      .set('x-bambook-delegation', 'bmd1_dummy_delegation')
      .send({ jsonrpc: '2.0', id: 1, method: 'tools/list' })
      .expect(200);
    const allowedNames = allowedRes.body.result.tools.map((t: any) => t.name);
    expect(allowedNames).toContain('bambook_query');
    expect(allowedNames).toContain('bambook_get_orders');
    expect(allowedNames).not.toContain('bambook_fabric_cost_calc');

    // 2. Revoking orders:read in live DB immediately prunes business object tools on next tools/list
    liveDelegationAuth = { roles: [], permissions: ['ai:chat'], departmentIds: [], authorizationLoaded: true };
    const revokedRes = await request(app)
      .post('/api/mist/mcp')
      .set('x-bambook-delegation', 'bmd1_dummy_delegation')
      .send({ jsonrpc: '2.0', id: 2, method: 'tools/list' })
      .expect(200);
    const revokedNames = revokedRes.body.result.tools.map((t: any) => t.name);
    expect(revokedNames).not.toContain('bambook_query');
    expect(revokedNames).not.toContain('bambook_get_orders');
    expect(revokedNames).toEqual(['bambook_workspaces', 'bambook_commands', 'bambook_manual', 'bambook_audit', 'bambook_file_text']);

    // 3. controlKey mixed batch [tools/call, tools/list] preserves controlAuth across taskSessionActor re-hydrate
    const mixedRes = await request(app)
      .post('/api/mist/mcp')
      .set('x-bambook-task-control', 'bmc1_dummy_token')
      .set('Mcp-Session-Id', 'bms1_valid')
      .send([
        { jsonrpc: '2.0', id: 10, method: 'tools/call', params: { name: 'bambook_query', arguments: { type: 'order' } } },
        { jsonrpc: '2.0', id: 11, method: 'tools/list' },
      ])
      .expect(200);
    const mixedListReply = mixedRes.body.find((entry: any) => entry.id === 11);
    const mixedNames = mixedListReply.result.tools.map((t: any) => t.name);
    expect(mixedNames).toContain('bambook_query');
    expect(mixedNames).toContain('bambook_get_orders');
    expect(mixedNames).not.toContain('bambook_fabric_cost_calc');
  });

  it('S15: exactBody rejects non-plain objects and 429 refreshes LRU position so active offenders are not evicted', async () => {
    const nullProto = Object.assign(Object.create(null), { name: 'ok' });
    expect(exactBody({ name: 'ok' }, ['name'])).toEqual({ name: 'ok' });
    expect(exactBody(nullProto, ['name'])).toBe(nullProto);
    for (const invalid of [Object.create({ name: 'inherited' }), new Date(), new Map(), /re/, [], null, 'str', 42]) {
      expect(() => exactBody(invalid, ['name'])).toThrow('请求字段无效');
    }
    // Object.create(null) with dangerous own keys (__proto__ / hasOwnProperty / constructor) must be rejected
    const protoNull = Object.create(null);
    Object.defineProperty(protoNull, '__proto__', { value: { admin: true }, enumerable: true });
    expect(() => exactBody(protoNull, ['name', '__proto__'])).toThrow('请求字段无效');
    const hasOwnNull = Object.assign(Object.create(null), { hasOwnProperty: () => true });
    expect(() => exactBody(hasOwnNull, ['name'])).toThrow('请求字段无效');

    // recent.length === 0 && cost > maxPerWindow must NOT leave empty entries or exceed maxTrackedKeys
    const limiter = createSlidingWindowRateLimiter({
      maxPerWindow: 2,
      windowMs: 60_000,
      maxTrackedKeys: 2,
      code: 'RATE_LIMITED',
      message: 'too many',
    });
    limiter.check('u-1', 1);
    limiter.check('u-2', 1);
    expect(limiter.trackedKeys()).toBe(2);
    for (const attacker of ['u-big-1', 'u-big-2', 'u-big-3']) {
      expect(() => limiter.check(attacker, 5)).toThrow('too many');
    }
    expect(limiter.trackedKeys()).toBe(2);

    const app = express();
    app.use('/api/mist', createMistRouter({
      repository: {} as any,
      rateLimits: { maxTrackedKeys: 2, mcpMaxPerMin: 1 },
      authenticate: (req, _res, next) => {
        (req as any).actor = testActor(String(req.headers['x-test-user'] || 'u-default'));
        next();
      },
    }));
    const ping = (user: string) =>
      request(app).post('/api/mist/mcp').set('x-test-user', user).send({ jsonrpc: '2.0', id: 1, method: 'ping' });

    await ping('u-a').expect(200); // map: [u-a]
    await ping('u-b').expect(200); // map: [u-a, u-b]
    expect((await ping('u-a')).status).toBe(429); // LRU refresh -> map: [u-b, u-a]
    await ping('u-c').expect(200); // evicts u-b (oldest), keeps u-a -> map: [u-a, u-c]
    expect((await ping('u-a')).status).toBe(429); // active offender u-a remains throttled
  });

  it('W151-P1-7: rejects concurrent /assistant with 429 BEFORE DB reads, uses single-tx authorizeAssistantContinuation for fast continuation, and always releases slot', async () => {
    const repo = new MistRepository(new MemoryMistDatabase(), mistContract as MistContract, new MistPrivateFiles(root), auth.authorize);
    auth.users.get('owner')!.permissions.push('ai:chat');
    const getForAssistantSpy = vi.spyOn(repo, 'getForAssistant');
    const authContSpy = vi.spyOn(repo, 'authorizeAssistantContinuation');
    const authStatusSpy = vi.spyOn(repo, 'authorizeAssistantStatus');
    const currentActorSpy = vi.spyOn(repo, 'currentActor');
    const revisionOfSpy = vi.spyOn(repo, 'revisionOf');
    let releaseFirst!: () => void;
    let firstEntered!: () => void;
    const enteredPromise = new Promise<void>(resolve => { firstEntered = resolve; });
    const holdPromise = new Promise<void>(resolve => { releaseFirst = resolve; });
    const completeMock = vi.fn(async () => {
      firstEntered();
      await holdPromise;
      return '已完成回答。';
    });

    const app = express();
    app.use(express.json());
    app.use('/api/mist', createMistRouter({
      repository: repo,
      assistantDeps: {
        providers: () => [{ id: 'mock', baseUrl: 'https://mock.invalid/v1', apiKey: 'test', model: 'mock' }],
        subscription: () => null,
        complete: completeMock,
      },
      authenticate: (req, res, next) => {
        const id = req.headers['x-test-user'];
        if (typeof id !== 'string') { res.status(401).json({ error: 'UNAUTHORIZED' }); return; }
        (req as any).actor = testActor(id);
        next();
      },
    }));
    const ws = (await request(app).get('/api/mist/workspaces/default').set('x-test-user', 'owner').expect(200)).body.workspace;
    getForAssistantSpy.mockClear();
    authContSpy.mockClear();
    authStatusSpy.mockClear();
    currentActorSpy.mockClear();
    revisionOfSpy.mockClear();

    // 1) Start first in-flight request; second concurrent request hits 429 BEFORE getForAssistant / authorizeAssistantContinuation
    const firstReq = request(app).post(`/api/mist/workspaces/${ws.id}/assistant`).set('x-test-user', 'owner').send({ message: '第一问' }).then(r => r);
    await enteredPromise;
    expect(getForAssistantSpy).toHaveBeenCalledTimes(1);

    const busyRes = await request(app).post(`/api/mist/workspaces/${ws.id}/assistant`).set('x-test-user', 'owner').send({ message: '并发第二问' });
    expect(busyRes.status).toBe(429);
    expect(busyRes.body.error.code).toBe('MIST_ASSISTANT_BUSY');
    expect(getForAssistantSpy).toHaveBeenCalledTimes(1);
    expect(authContSpy).toHaveBeenCalledTimes(0);
    expect(authStatusSpy).toHaveBeenCalledTimes(0);

    releaseFirst();
    const firstRes = await firstReq;
    expect(firstRes.status).toBe(200);

    // 2) Fast continuation uses single-tx authorizeAssistantContinuation (no authorizeAssistantStatus / currentActor / revisionOf / getForAssistant)
    completeMock.mockResolvedValueOnce('继续操作。\n```bambook-guide\n[{"target":"orders.create","title":"新建订单","tip":"点击"}]\n```');
    const contRes = await request(app).post(`/api/mist/workspaces/${ws.id}/assistant`).set('x-test-user', 'owner').send({
      message: '继续下一步',
      continuationMode: true,
      pageTargets: [{ key: 'orders.create', label: '新建订单' }],
    });
    expect(contRes.status).toBe(200);
    expect(contRes.body.revision).toBe(ws.revision);
    expect(getForAssistantSpy).toHaveBeenCalledTimes(1);
    expect(authContSpy).toHaveBeenCalledTimes(1);
    expect(authStatusSpy).toHaveBeenCalledTimes(0);
    expect(currentActorSpy).toHaveBeenCalledTimes(0);
    expect(revisionOfSpy).toHaveBeenCalledTimes(0);

    // 2b) continuationMode with ONLY disallowed keys falls back to repository.getForAssistant (never fake empty state: {})
    completeMock.mockResolvedValueOnce('已按正常上下文回答。');
    await request(app).post(`/api/mist/workspaces/${ws.id}/assistant`).set('x-test-user', 'owner').send({
      message: '继续查看',
      continuationMode: true,
      pageTargets: [{ key: 'home.manual', label: '手册' }],
    }).expect(200);
    expect(getForAssistantSpy).toHaveBeenCalledTimes(2);
    expect(authContSpy).toHaveBeenCalledTimes(1);

    // 3) Slot is released even when complete throws; next call succeeds
    completeMock.mockRejectedValueOnce(new Error('model boom'));
    await request(app).post(`/api/mist/workspaces/${ws.id}/assistant`).set('x-test-user', 'owner').send({ message: '报错测试' }).expect(502);
    completeMock.mockResolvedValueOnce('恢复正常。');
    await request(app).post(`/api/mist/workspaces/${ws.id}/assistant`).set('x-test-user', 'owner').send({ message: '恢复测试' }).expect(200);
  });

  it('W153-P1-7: authorizeAssistantContinuation runs in ONE Serializable tx, selects metadata only for company libraries, enforces auth/tenant/member/archive/agent checks, and route falls back when mock repo omits it', async () => {
    const db = new MemoryMistDatabase();
    const txSpy = vi.spyOn(db, '$transaction');
    let selectArg: unknown;
    const origTransact = db.$transaction.bind(db);
    vi.spyOn(db, '$transaction').mockImplementation(async (fn: any, opts: any) => {
      return origTransact(async (tx: any) => {
        const origFindFirst = tx.mistWorkspace.findFirst.bind(tx.mistWorkspace);
        tx.mistWorkspace.findFirst = async (args: any) => {
          selectArg = args?.select;
          return origFindFirst(args);
        };
        return fn(tx);
      }, opts);
    });

    const repo = new MistRepository(db, mistContract as MistContract, new MistPrivateFiles(root), auth.authorize);
    auth.users.get('owner')!.permissions.push('ai:chat');
    auth.users.get('other')!.permissions.push('ai:chat');

    // Company library: single Serializable tx, metadata-only select (no state JSONB)
    const companyId = '11111111-1111-4111-8111-111111111111';
    const otherCompanyId = '22222222-2222-4222-8222-222222222222';
    const companyWsId = '33333333-3333-4333-8333-333333333333';
    db.workspaces.set(companyWsId, { id: companyWsId, companyId, ownerId: 'owner', slug: 'default', name: '模拟公司', revision: 7, state: { archived: false } });
    const companyActor = { ...testActor('owner'), companyId };

    txSpy.mockClear();
    const res = await repo.authorizeAssistantContinuation(companyActor, companyWsId);
    expect(txSpy).toHaveBeenCalledTimes(1);
    expect(txSpy.mock.calls[0]?.[1]).toMatchObject({ isolationLevel: 'Serializable' });
    expect(selectArg).toEqual({ id: true, name: true, companyId: true, ownerId: true, revision: true });
    expect(res.id).toBe(companyWsId);
    expect(res.revision).toBe(7);
    expect(res.actor.userId).toBe('owner');
    expect(res.actor.permissions).toContain('ai:chat');

    // Cross-company, invalid UUID, and mismatched/missing agentWorkspaceId are rejected (malformed/mismatched agent requests open zero transactions)
    await expect(repo.authorizeAssistantContinuation({ ...testActor('owner'), companyId: otherCompanyId }, companyWsId)).rejects.toMatchObject({ status: 404 });
    txSpy.mockClear();
    await expect(repo.authorizeAssistantContinuation(companyActor, 'not-a-uuid')).rejects.toMatchObject({ status: 400 });
    await expect(repo.authorizeAssistantContinuation({ ...companyActor, actorKind: 'agent', agentWorkspaceId: otherCompanyId } as any, companyWsId)).rejects.toMatchObject({ status: 404 });
    await expect(repo.authorizeAssistantContinuation({ ...companyActor, actorKind: 'agent' } as any, companyWsId)).rejects.toMatchObject({ status: 404 });
    expect(txSpy).toHaveBeenCalledTimes(0);

    // Revoking ai:chat rejects immediately
    auth.users.get('other')!.permissions = ['products:write'];
    await expect(repo.authorizeAssistantContinuation({ ...testActor('other'), companyId }, companyWsId)).rejects.toMatchObject({ status: 403 });

    // Personal workspace: owner allowed, non-member 404, archived 404
    const personalWs = await repo.create(testActor('owner'), { name: '模拟个人空间' });
    await expect(repo.authorizeAssistantContinuation(testActor('owner'), personalWs.id)).resolves.toMatchObject({ id: personalWs.id, revision: personalWs.revision });
    auth.users.get('other')!.permissions.push('ai:chat');
    await expect(repo.authorizeAssistantContinuation(testActor('other'), personalWs.id)).rejects.toMatchObject({ status: 404 });
    const archivedRow = db.workspaces.get(personalWs.id)!;
    archivedRow.state = { ...archivedRow.state, workspaceArchive: { at: '2026-12-20T00:00:00Z', by: 'owner' } };
    await expect(repo.authorizeAssistantContinuation(testActor('owner'), personalWs.id)).rejects.toMatchObject({ status: 404 });

    // Route backward-compatibility fallback when mock repository omits authorizeAssistantContinuation
    const fallbackStatusSpy = vi.fn(async () => {});
    const fallbackActorSpy = vi.fn(async (a: any) => a);
    const fallbackRevisionSpy = vi.fn(async () => ({ id: companyWsId, revision: 9 }));
    const fallbackGetSpy = vi.fn(async () => { throw new Error('should not call getForAssistant'); });
    const legacyApp = express();
    legacyApp.use(express.json());
    legacyApp.use('/api/mist', createMistRouter({
      repository: {
        authorizeAssistantStatus: fallbackStatusSpy,
        currentActor: fallbackActorSpy,
        revisionOf: fallbackRevisionSpy,
        getForAssistant: fallbackGetSpy,
      } as any,
      assistantDeps: {
        providers: () => [{ id: 'mock', baseUrl: 'https://mock.invalid/v1', apiKey: 'test', model: 'mock' }],
        subscription: () => null,
        complete: vi.fn(async () => '兼容回退成功。'),
      },
      authenticate: (req, _res, next) => {
        (req as any).actor = { ...testActor('owner'), companyId };
        next();
      },
    }));
    const legacyRes = await request(legacyApp).post(`/api/mist/workspaces/${companyWsId}/assistant`).send({
      message: '继续下一步',
      continuationMode: true,
      pageTargets: [{ key: 'orders.create', label: '新建订单' }],
    });
    expect(legacyRes.status).toBe(200);
    expect(legacyRes.body.revision).toBe(9);
    expect(fallbackStatusSpy).toHaveBeenCalledTimes(1);
    expect(fallbackActorSpy).toHaveBeenCalledTimes(1);
    expect(fallbackRevisionSpy).toHaveBeenCalledTimes(1);
    expect(fallbackGetSpy).toHaveBeenCalledTimes(0);
  });

  it('W170: rate-limits /agent/mail-receiving (429), rejects unsafe expectedRevision on file upload (400), and sets private no-store on authenticated GETs', async () => {
    const wsId = '00000000-0000-4000-8000-000000000770';
    const recordReadSpy = vi.fn(async () => undefined);
    const getForAgentSpy = vi.fn(async (a: any) => ({
      workspace: { id: wsId, name: 'Mock', revision: 3, state: { orders: [], customers: [], quotes: [], emails: [], email: { accounts: [], messages: [], drafts: [], sends: [] } } },
      actor: a,
    }));
    const mailStateViewsSpy = vi.fn(async () => []);
    const mailReceivingViewsSpy = vi.fn(async () => []);
    const app = express();
    app.use(express.json());
    app.use('/api/mist', createMistRouter({
      repository: {
        listReviews: vi.fn(async () => []),
        reviewReceipt: vi.fn(async () => ({ id: 'r1' })),
        list: vi.fn(async () => []),
        listSummaries: vi.fn(async () => []),
        listArchived: vi.fn(async () => []),
        revisionOf: vi.fn(async () => ({ id: wsId, revision: 3 })),
        authorizeAssistantStatus: vi.fn(async () => undefined),
        teamScopes: vi.fn(async () => ({ teams: [] })),
        receipt: vi.fn(async () => ({ requestId: 'req-1' })),
        getForAgent: getForAgentSpy,
        mailStateViews: mailStateViewsSpy,
        recordAgentTaskRead: recordReadSpy,
      } as any,
      mail: { receivingViews: mailReceivingViewsSpy } as any,
      rateLimits: { agentReadMaxPerMin: 10 },
      authenticate: (req, _res, next) => {
        (req as any).actor = req.path.includes('/agent/')
          ? { ...testActor('owner'), actorKind: 'agent', agentWorkspaceId: wsId }
          : testActor('owner');
        next();
      },
    }));

    // 1. /agent/mail-receiving records read and enforces agentReadMaxPerMin -> 429 on exhaustion
    const mailOk = await request(app).get(`/api/mist/workspaces/${wsId}/agent/mail-receiving`);
    expect(mailOk.status).toBe(200);
    expect(mailOk.headers['cache-control']).toBe('private, no-store');
    expect(recordReadSpy).toHaveBeenCalledTimes(1);

    // 2. POST /workspaces/:id/files rejects unsafe integer expectedRevision with 400
    const unsafeUpload = await request(app)
      .post(`/api/mist/workspaces/${wsId}/files`)
      .field('requestId', 'unsafe-rev-1')
      .field('expectedRevision', '9007199254740992')
      .attach('file', Buffer.from('hello'), { filename: 'note.txt', contentType: 'text/plain' });
    expect(unsafeUpload.status).toBe(400);
    expect(unsafeUpload.body.error.code).toBe('INVALID_INPUT');

    // 3. Authenticated GET endpoints return Cache-Control: private, no-store (including 3 agent read GETs)
    const noStorePaths = [
      '/api/mist/reviews',
      `/api/mist/reviews/${wsId}/receipts/req-1`,
      '/api/mist/workspaces',
      '/api/mist/workspaces?summary=1',
      '/api/mist/workspaces/archived',
      `/api/mist/workspaces/${wsId}/revision`,
      `/api/mist/workspaces/${wsId}/assistant/status`,
      `/api/mist/workspaces/${wsId}/team-scopes`,
      `/api/mist/workspaces/${wsId}/receipts/req-1`,
    ];
    for (const p of noStorePaths) {
      const res = await request(app).get(p);
      expect(res.status, p).toBe(200);
      expect(res.headers['cache-control'], p).toBe('private, no-store');
    }
    for (const agentPath of [
      `/api/mist/workspaces/${wsId}/agent/query?type=order`,
      `/api/mist/workspaces/${wsId}/agent/objects/order/missing`,
      `/api/mist/workspaces/${wsId}/agent/objects/order/missing/related`,
    ]) {
      const res = await request(app).get(agentPath);
      expect(res.headers['cache-control'], agentPath).toBe('private, no-store');
    }

    // 4. Exhaust remaining agentReadMaxPerMin budget -> 429
    let limitedStatus = 0;
    for (let i = 0; i < 12; i++) {
      const res = await request(app).get(`/api/mist/workspaces/${wsId}/agent/mail-receiving`);
      if (res.status === 429) { limitedStatus = 429; break; }
    }
    expect(limitedStatus).toBe(429);
  });

  it('W177: platformAdmin rejects mixed companyMembers/roles with 403 PLATFORM_IDENTITY_ONLY', async () => {
    const selectedArgs: any[] = [];
    let account: any = { platformRole: 'platform_admin', status: 'active', deletedAt: null, companyMembers: [{ id: 'cm-1' }], roles: [] };
    const prisma = {
      userAccount: {
        findUnique: vi.fn(async (args: any) => {
          selectedArgs.push(args);
          return account;
        }),
      },
      auditLog: { create: vi.fn(async () => ({})) },
    };
    const a = express();
    a.use(express.json());
    a.use('/api/mist', createMistRouter({
      prisma,
      repository: {} as any,
      platformProviders: { list: () => ({ providers: [], order: [] }) } as any,
      authenticate: (req, _res, next) => {
        (req as any).actor = { userId: 'mixed-admin', roles: [], permissions: [], departmentIds: [], authorizationLoaded: true, platformOnly: true };
        next();
      },
    }));

    const memberRes = await request(a).get('/api/mist/ai/platform-model');
    expect(memberRes.status).toBe(403);
    expect(memberRes.body.error.code).toBe('PLATFORM_IDENTITY_ONLY');
    expect(selectedArgs[0].select.companyMembers).toEqual({ select: { id: true }, orderBy: { id: 'asc' }, take: 1 });
    expect(selectedArgs[0].select.roles).toEqual({ select: { id: true }, orderBy: { id: 'asc' }, take: 1 });

    account = { platformRole: 'platform_admin', status: 'active', deletedAt: null, companyMembers: [], roles: [{ id: 'r-1' }] };
    const roleRes = await request(a).get('/api/mist/ai/platform-model');
    expect(roleRes.status).toBe(403);
    expect(roleRes.body.error.code).toBe('PLATFORM_IDENTITY_ONLY');

    account = { platformRole: 'platform_admin', status: 'active', deletedAt: null, companyMembers: [], roles: [] };
    const okRes = await request(a).get('/api/mist/ai/platform-model');
    expect(okRes.status).toBe(200);
  });

  it('W177: checks getForAgent before fileText and mail.receivingViews', async () => {
    const wsId = '00000000-0000-4000-8000-000000000777';
    const order: string[] = [];
    let deny = true;
    const fileTextSpy = vi.fn(async () => { order.push('fileText'); return { kind: 'text', text: 'ok' }; });
    const receivingSpy = vi.fn(async () => { order.push('receivingViews'); return []; });
    const mailStateSpy = vi.fn(async () => { order.push('mailStateViews'); return []; });
    const getForAgentSpy = vi.fn(async () => {
      order.push('getForAgent');
      if (deny) throw new MistApiError('FORBIDDEN', 'denied', 403);
      return { workspace: { id: wsId, name: 'Mock', revision: 1 }, actor: testActor('owner') };
    });
    const recordReadSpy = vi.fn(async () => undefined);
    const a = express();
    a.use(express.json());
    a.use('/api/mist', createMistRouter({
      repository: {
        getForAgent: getForAgentSpy,
        fileText: fileTextSpy,
        mailStateViews: mailStateSpy,
        recordAgentTaskRead: recordReadSpy,
      } as any,
      mail: { receivingViews: receivingSpy } as any,
      authenticate: (req, _res, next) => {
        (req as any).actor = req.path.includes('/agent/')
          ? { ...testActor('owner'), actorKind: 'agent', agentWorkspaceId: wsId }
          : testActor('owner');
        next();
      },
    }));

    // Denied agent requests fail fast without disk/parse or mail I/O
    expect((await request(a).get(`/api/mist/workspaces/${wsId}/agent/files/f-1/text`)).status).toBe(403);
    expect(fileTextSpy).not.toHaveBeenCalled();
    expect((await request(a).get(`/api/mist/workspaces/${wsId}/agent/mail-receiving`)).status).toBe(403);
    expect(receivingSpy).not.toHaveBeenCalled();
    expect(mailStateSpy).not.toHaveBeenCalled();

    // Allowed requests invoke getForAgent strictly before fileText / receivingViews
    deny = false;
    order.length = 0;
    expect((await request(a).get(`/api/mist/workspaces/${wsId}/agent/files/f-1/text`)).status).toBe(200);
    expect(order).toEqual(['getForAgent', 'fileText']);

    order.length = 0;
    expect((await request(a).get(`/api/mist/workspaces/${wsId}/agent/mail-receiving`)).status).toBe(200);
    expect(order).toEqual(['getForAgent', 'receivingViews', 'mailStateViews']);
  });

  it('W177: rate-limits provider connection test and chatgpt subscription login per user (429)', async () => {
    const startLogin = vi.fn(async () => ({ loginId: 'login-1', state: 'pending', userCode: 'ABCD-1234' }));
    const fetchSpy = vi.fn(async () => new Response(JSON.stringify({ choices: [{ message: { content: 'ok' } }] }), { status: 200 }));
    vi.stubGlobal('fetch', fetchSpy);
    const a = express();
    a.use(express.json());
    a.use('/api/mist', createMistRouter({
      prisma: {
        userAccount: { findUnique: async () => ({ platformRole: 'platform_admin', status: 'active', deletedAt: null, companyMembers: [], roles: [] }) },
        auditLog: { create: async () => ({}) },
      },
      repository: {
        currentActor: async (act: any) => act,
      } as any,
      subscriptions: { startLogin, status: () => ({ connected: false }) } as any,
      platformProviders: {
        get: () => ({ id: 'p-1', name: 'Mock', baseUrl: 'https://llm.example.test/v1', apiKey: 'sk-mock-key-1234', model: 'm-1', enabled: true }),
      } as any,
      rateLimits: { providerTestMaxPerMin: 2, subscriptionLoginMaxPerMin: 2 },
      authenticate: (req, _res, next) => {
        const uid = String(req.headers['x-test-user'] || 'u1');
        (req as any).actor = { userId: uid, roles: [], permissions: ['ai:chat'], departmentIds: [], authorizationLoaded: true, platformOnly: uid === 'admin' };
        next();
      },
    }));

    try {
      expect((await request(a).post('/api/mist/ai/platform-model/providers/p-1/test').set('x-test-user', 'admin').send({})).status).toBe(200);
      expect((await request(a).post('/api/mist/ai/platform-model/providers/p-1/test').set('x-test-user', 'admin').send({})).status).toBe(200);
      const testLimited = await request(a).post('/api/mist/ai/platform-model/providers/p-1/test').set('x-test-user', 'admin').send({});
      expect(testLimited.status).toBe(429);
      expect(testLimited.body.error.code).toBe('MIST_PROVIDER_TEST_RATE_LIMITED');
      expect(Number(testLimited.headers['retry-after'])).toBeGreaterThanOrEqual(1);
      expect(fetchSpy).toHaveBeenCalledTimes(2);

      expect((await request(a).post('/api/mist/ai/subscriptions/chatgpt/login').set('x-test-user', 'u1').send({})).status).toBe(201);
      expect((await request(a).post('/api/mist/ai/subscriptions/chatgpt/login').set('x-test-user', 'u1').send({})).status).toBe(201);
      const loginLimited = await request(a).post('/api/mist/ai/subscriptions/chatgpt/login').set('x-test-user', 'u1').send({});
      expect(loginLimited.status).toBe(429);
      expect(loginLimited.body.error.code).toBe('MIST_SUBSCRIPTION_LOGIN_RATE_LIMITED');
      expect(Number(loginLimited.headers['retry-after'])).toBeGreaterThanOrEqual(1);
      expect(startLogin).toHaveBeenCalledTimes(2);

      // Independent per-user bucket
      expect((await request(a).post('/api/mist/ai/subscriptions/chatgpt/login').set('x-test-user', 'u2').send({})).status).toBe(201);
      expect(startLogin).toHaveBeenCalledTimes(3);

      // Platform admin chatgpt login shares the same per-user sliding window limiter
      expect((await request(a).post('/api/mist/ai/platform-model/chatgpt/login').set('x-test-user', 'admin').send({})).status).toBe(201);
      expect((await request(a).post('/api/mist/ai/platform-model/chatgpt/login').set('x-test-user', 'admin').send({})).status).toBe(201);
      const platformLoginLimited = await request(a).post('/api/mist/ai/platform-model/chatgpt/login').set('x-test-user', 'admin').send({});
      expect(platformLoginLimited.status).toBe(429);
      expect(platformLoginLimited.body.error.code).toBe('MIST_SUBSCRIPTION_LOGIN_RATE_LIMITED');
      expect(Number(platformLoginLimited.headers['retry-after'])).toBeGreaterThanOrEqual(1);
      expect(startLogin).toHaveBeenCalledTimes(5);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('W2-C: routes simple greetings, pure UI actions, and pure software guides through lightweight authorizeAssistantContinuation (zero getForAssistant) while falling back for recordLabel/sourceIds/business queries', async () => {
    const repo = new MistRepository(new MemoryMistDatabase(), mistContract as MistContract, new MistPrivateFiles(root), auth.authorize);
    auth.users.get('owner')!.permissions.push('ai:chat', 'orders:read');
    const getForAssistantSpy = vi.spyOn(repo, 'getForAssistant');
    const lightweightAuthSpy = vi.spyOn(repo, 'authorizeAssistantContinuation');

    const fastApp = express();
    fastApp.use(express.json());
    fastApp.use('/api/mist', createMistRouter({
      repository: repo,
      assistantDeps: {
        providers: () => [{ id: 'mock', baseUrl: 'https://mock.invalid/v1', apiKey: 'test', model: 'mock' }],
        subscription: () => null,
        complete: async () => '好的，已收到。',
      },
      authenticate: (req, res, next) => {
        const id = req.headers['x-test-user'];
        if (typeof id !== 'string') { res.status(401).json({ error: 'UNAUTHORIZED' }); return; }
        (req as any).actor = testActor(id);
        next();
      },
    }));

    const ws = (await request(fastApp).get('/api/mist/workspaces/default').set('x-test-user', 'owner').expect(200)).body.workspace;
    getForAssistantSpy.mockClear();
    lightweightAuthSpy.mockClear();

    // 1) Greeting -> lightweight fast-lane
    await request(fastApp).post(`/api/mist/workspaces/${ws.id}/assistant`).set('x-test-user', 'owner').send({ message: '你好，你是谁？' }).expect(200);
    // 2) Pure UI action with valid pageTargets -> lightweight fast-lane
    await request(fastApp).post(`/api/mist/workspaces/${ws.id}/assistant`).set('x-test-user', 'owner').send({
      message: '切换到面料订单页签',
      pageTargets: [{ key: 'orders.tab.fabric', label: '面料订单', kind: 'tab' }],
    }).expect(200);
    // 3) Pure software guide -> lightweight fast-lane
    await request(fastApp).post(`/api/mist/workspaces/${ws.id}/assistant`).set('x-test-user', 'owner').send({
      message: '新手第一步怎么在系统里批量导入订单？',
      currentView: 'orders',
    }).expect(200);

    expect(lightweightAuthSpy).toHaveBeenCalledTimes(3);
    expect(getForAssistantSpy).toHaveBeenCalledTimes(0);

    // 4) Real business query -> full getForAssistant
    await request(fastApp).post(`/api/mist/workspaces/${ws.id}/assistant`).set('x-test-user', 'owner').send({
      message: '哪些本组订单已过交期，逐张说明原因和下一步？',
    }).expect(200);
    // 5) Explicit pageContext.recordLabel -> full getForAssistant
    await request(fastApp).post(`/api/mist/workspaces/${ws.id}/assistant`).set('x-test-user', 'owner').send({
      message: '你好',
      pageContext: { view: 'orders/detail', recordLabel: 'SO-001' },
    }).expect(200);

    expect(getForAssistantSpy).toHaveBeenCalledTimes(2);
  });

  it('W3-A P0-4: carries actor-scoped item in SSE done, enforces checkSessionRevoked before streaming done, and falls back to state-only above 64KB', async () => {
    const repo = new MistRepository(new MemoryMistDatabase(), testContract, new MistPrivateFiles(root), auth.authorize);
    let revoked = false;
    let taskViewByActor = (actorId: string, state: string, result: string) => ({
      id: 'task-p04',
      identityId: 'pa',
      executor: 'platform',
      ownerId: actorId,
      state,
      version: state === 'running' ? 1 : 2,
      result: actorId === 'restricted-user' ? '' : result,
      contentRestricted: actorId === 'restricted-user',
      updatedAt: '2026-12-22T00:00:01Z',
    });
    let currentState = 'running';
    let currentResult = '同权核对结论';
    const getTaskSpy = vi.spyOn(repo, 'getAgentTask').mockImplementation(async (currentActor: any) =>
      taskViewByActor(currentActor.userId, currentState, currentResult) as any,
    );

    const sseApp = express();
    sseApp.use('/api/mist', createMistRouter({
      repository: repo,
      sseHeartbeatMs: 60_000,
      checkSessionRevoked: async () => revoked,
      authenticate: (req, _res, next) => {
        (req as any).actor = testActor(String(req.headers['x-test-user'] ?? 'owner'));
        next();
      },
    }));
    const server = await new Promise<http.Server>(resolve => {
      const s = sseApp.listen(0, '127.0.0.1', () => resolve(s));
    });
    const port = (server.address() as AddressInfo).port;
    const readSse = (userId: string) => new Promise<{ status: number; body: string }>((resolve, reject) => {
      const req = http.request({
        host: '127.0.0.1',
        port,
        path: '/api/mist/workspaces/ws-p04/agent-tasks/task-p04/stream',
        headers: { 'x-test-user': userId, Accept: 'text/event-stream' },
      }, res => {
        let body = '';
        res.setEncoding('utf8');
        res.on('data', chunk => { body += chunk; });
        res.on('end', () => resolve({ status: res.statusCode ?? 0, body }));
        res.on('close', () => resolve({ status: res.statusCode ?? 0, body }));
      });
      req.on('error', reject);
      req.end();
    });
    const parseDone = (body: string) => {
      const m = /event: done\ndata: ([^\n]+)\n\n/.exec(body);
      return m ? JSON.parse(m[1]) : null;
    };

    const key = 'ws-p04:task-p04';
    try {
      // 1) Connect-time terminal state directly reuses authorized task with { state, item }
      currentState = 'succeeded';
      currentResult = '建连即终态结果';
      getTaskSpy.mockClear();
      const terminalRes = await readSse('owner');
      expect(terminalRes.status).toBe(200);
      expect(getTaskSpy).toHaveBeenCalledTimes(1);
      expect(parseDone(terminalRes.body)).toMatchObject({
        state: 'succeeded',
        item: { id: 'task-p04', state: 'succeeded', result: '建连即终态结果' },
      });

      // 2) Streaming done uses each connection's own currentActor view (never broadcasts worker memory)
      currentState = 'running';
      currentResult = '';
      platformTaskStream.reset(key);
      const ownerStream = readSse('owner');
      const restrictedStream = readSse('restricted-user');
      await vi.waitFor(() => expect(platformTaskStream.activeSubscriberCount(key)).toBe(2));

      currentState = 'succeeded';
      currentResult = '仅授权人可见正文';
      platformTaskStream.complete(key, 'succeeded');
      const [ownerDone, restrictedDone] = await Promise.all([ownerStream, restrictedStream]);
      expect(parseDone(ownerDone.body)).toMatchObject({
        state: 'succeeded',
        item: { id: 'task-p04', ownerId: 'owner', result: '仅授权人可见正文', contentRestricted: false },
      });
      expect(parseDone(restrictedDone.body)).toMatchObject({
        state: 'succeeded',
        item: { id: 'task-p04', ownerId: 'restricted-user', result: '', contentRestricted: true },
      });

      // 3) Revoked session before streaming done -> closes without emitting done/item
      currentState = 'running';
      revoked = false;
      platformTaskStream.reset(key);
      const revokedStream = readSse('owner');
      await vi.waitFor(() => expect(platformTaskStream.activeSubscriberCount(key)).toBe(1));
      revoked = true;
      currentState = 'succeeded';
      currentResult = '撤权后不得下发';
      platformTaskStream.complete(key, 'succeeded');
      const revokedOut = await revokedStream;
      expect(revokedOut.body).not.toContain('event: done');
      expect(revokedOut.body).not.toContain('撤权后不得下发');

      // 4) Payload > 64KB degrades cleanly to state-only { state } (both streaming and connect-time terminal)
      revoked = false;
      currentState = 'running';
      platformTaskStream.reset(key);
      const hugeStream = readSse('owner');
      await vi.waitFor(() => expect(platformTaskStream.activeSubscriberCount(key)).toBe(1));
      currentState = 'succeeded';
      currentResult = '长'.repeat(MAX_STREAM_BUFFER_CHARS + 1024);
      platformTaskStream.complete(key, 'succeeded');
      const hugeOut = await hugeStream;
      const hugeDone = parseDone(hugeOut.body);
      expect(hugeDone).toEqual({ state: 'succeeded' });
      expect(hugeDone).not.toHaveProperty('item');

      // Connect-time terminal > 64KB also degrades to state-only
      const hugeConnectOut = await readSse('owner');
      expect(parseDone(hugeConnectOut.body)).toEqual({ state: 'succeeded' });
    } finally {
      closeActiveStreams();
      platformTaskStream.closeAll();
      await new Promise<void>(resolve => server.close(() => resolve()));
    }
  });

  it('W4-B: enforces sliding-window rate limits on /daily-brief, /daily-brief/refresh, and POST .../agent-automations/:id/test-run', async () => {
    const db = new MemoryMistDatabase();
    const repo = new MistRepository(db as any, mistContract as MistContract, new MistPrivateFiles(root), auth.authorize);
    repo.setPlatformTaskRuntime(() => true);
    auth.users.set('owner', {
      active: true,
      permissions: ['ai:chat', 'orders:read', 'emails:read', 'relations:read'],
    });
    const rlApp = express();
    rlApp.use(express.json());
    rlApp.use('/api/mist', createMistRouter({
      repository: repo,
      authenticate: (req, res, next) => {
        const id = req.headers['x-test-user'];
        if (typeof id !== 'string') { res.status(401).json({ error: 'UNAUTHORIZED' }); return; }
        (req as any).actor = testActor(id);
        next();
      },
      rateLimits: {
        dailyBriefMaxPerMin: 2,
        dailyBriefRefreshMaxPerMin: 1,
        automationTestRunMaxPerMin: 1,
      },
    }));

    const ws = (await request(rlApp).get('/api/mist/workspaces/default').set('x-test-user', 'owner').expect(200)).body.workspace;
    const base = `/api/mist/workspaces/${ws.id}`;

    // 1) /daily-brief rate limit (2/min -> 3rd returns 429)
    await request(rlApp).get(`${base}/daily-brief?locale=zh-CN`).set('x-test-user', 'owner').expect(200);
    await request(rlApp).get(`${base}/daily-brief?locale=zh-CN`).set('x-test-user', 'owner').expect(200);
    const brief429 = await request(rlApp).get(`${base}/daily-brief?locale=zh-CN`).set('x-test-user', 'owner').expect(429);
    expect(brief429.body.error.code).toBe('MIST_DAILY_BRIEF_RATE_LIMITED');

    // 2) /daily-brief/refresh rate limit (1/min -> 2nd returns 429)
    await request(rlApp).post(`${base}/daily-brief/refresh`).set('x-test-user', 'owner').send({ locale: 'zh-CN' }).expect(200);
    const refresh429 = await request(rlApp).post(`${base}/daily-brief/refresh`).set('x-test-user', 'owner').send({ locale: 'zh-CN' }).expect(429);
    expect(refresh429.body.error.code).toBe('MIST_DAILY_BRIEF_REFRESH_RATE_LIMITED');

    // 3) POST .../agent-automations/:automationId/test-run creates a real task without advancing rule runs/watermarks & respects rate limit
    const createdRule = (await request(rlApp).post(`${base}/agent-automations`).set('x-test-user', 'owner').send({
      name: '每日简报试跑规则',
      trigger: 'daily',
      time: '09:00',
      instructions: '汇总今日重点订单',
    }).expect(201)).body.item;

    const testRunRes = await request(rlApp)
      .post(`${base}/agent-automations/${createdRule.id}/test-run`)
      .set('x-test-user', 'owner')
      .send({})
      .expect(201);
    expect(testRunRes.body.item.id).toBeTruthy();
    expect(testRunRes.body.item.automationId).toBe(createdRule.id);

    // Rule run history stays untouched after test-run
    const afterList = (await request(rlApp).get(`${base}/agent-automations`).set('x-test-user', 'owner').expect(200)).body.items;
    expect(afterList.find((r: any) => r.id === createdRule.id)?.runs).toEqual([]);

    // 2nd test-run in same window hits rate limit 429
    const testRun429 = await request(rlApp)
      .post(`${base}/agent-automations/${createdRule.id}/test-run`)
      .set('x-test-user', 'owner')
      .send({})
      .expect(429);
    expect(testRun429.body.error.code).toBe('MIST_AUTOMATION_TEST_RUN_RATE_LIMITED');
  });

  it('W5-A P1-1, P1-6 & P2-1: pre-side-effect MCP rate/protocol checks, bmt1_ Bearer, high-cost route & invalid-credential limits, DELETE /mcp lease release + session revoke, 2025-03-26 omission, and tombstoned SSE fast close', async () => {
    const db = new MemoryMistDatabase();
    const localAuth = testAuthority();
    localAuth.users.get('owner')!.permissions = ['orders:read', 'orders:write', 'ai:chat', 'users:write', 'audit:read'];
    const ownerActor = { ...testActor('owner'), roles: [], permissions: [...localAuth.users.get('owner')!.permissions] };
    const repo = new MistRepository(db, testContract, new MistPrivateFiles(root), localAuth.authorize);
    const delegation = defaultAgentDelegation();
    const rlApp = express();
    rlApp.use(express.json());
    rlApp.use('/api/mist', createMistRouter({
      repository: repo,
      delegation,
      authenticate: (req, res, next) => {
        const id = req.headers['x-test-user'];
        if (typeof id !== 'string') { res.status(401).json({ error: 'UNAUTHORIZED' }); return; }
        (req as any).actor = id === 'owner' ? ownerActor : { ...testActor(id), roles: [] };
        next();
      },
      rateLimits: {
        mcpMaxPerMin: 6,
        agentAuditMaxPerMin: 1,
        agentTaskMaxPerMin: 1,
        agentConnectionMaxPerMin: 1,
        agentIssueMaxPerMin: 1,
        agentAuthFailMaxPerMin: 2,
      },
    }));

    const ws = (await request(rlApp).get('/api/mist/workspaces/default').set('x-test-user', 'owner').expect(200)).body.workspace;
    const base = `/api/mist/workspaces/${ws.id}`;
    const identityId = '11111111-1111-4111-8111-111111111111';
    const idRes = await request(rlApp).post(`${base}/agent-identities`).set('x-test-user', 'owner').send({
      id: identityId,
      name: '合成外接助手',
      ownerId: 'owner',
      mode: 'operate',
    }).expect(201);
    const createdIdentity = idRes.body.identity ?? idRes.body.item ?? idRes.body;
    const issueRes = await request(rlApp).post(`${base}/agent-identities/${identityId}/issue`).set('x-test-user', 'owner').send({
      requestId: 'issue-1',
      version: createdIdentity.version ?? 1,
    }).expect(200);
    const serviceKey = issueRes.body.token as string;
    const issuedIdentity = issueRes.body.identity ?? issueRes.body.item ?? issueRes.body;
    // 2nd issue hits agentIssueMaxPerMin (1/min)
    const issue429 = await request(rlApp).post(`${base}/agent-identities/${identityId}/issue`).set('x-test-user', 'owner').send({
      requestId: 'issue-2',
      version: issuedIdentity.version ?? 2,
    }).expect(429);
    expect(issue429.body.error.code).toBe('MIST_AGENT_ISSUE_RATE_LIMITED');

    // High-cost route rate limits: agent-audits, agent-connections, agent-tasks
    await request(rlApp).get(`${base}/agent-audits`).set('x-test-user', 'owner').expect(200);
    expect((await request(rlApp).get(`${base}/agent-audits`).set('x-test-user', 'owner').expect(429)).body.error.code).toBe('MIST_AGENT_AUDIT_RATE_LIMITED');
    await request(rlApp).get(`${base}/agent-connections`).set('x-test-user', 'owner').expect(200);
    expect((await request(rlApp).get(`${base}/agent-connections`).set('x-test-user', 'owner').expect(429)).body.error.code).toBe('MIST_AGENT_CONNECTION_RATE_LIMITED');
    await request(rlApp).get(`${base}/agent-tasks`).set('x-test-user', 'owner').expect(200);
    expect((await request(rlApp).get(`${base}/agent-tasks`).set('x-test-user', 'owner').expect(429)).body.error.code).toBe('MIST_AGENT_TASK_RATE_LIMITED');

    // Create task & issue bmc1_ task control credential directly via repo (bypassing already-exhausted user agentTask limiter)
    const createdTask = await repo.createAgentTask(ownerActor, ws.id, {
      requestId: 'task-w5-1',
      identityId,
      name: '外接限流与会话测试',
      instructions: '核对订单',
    });
    const ctrlIssued = await repo.issueAgentTaskControl(ownerActor, ws.id, createdTask.id, {
      requestId: 'ctrl-w5-1',
      version: createdTask.version,
    }, delegation.makeTaskControl);
    const bmcToken = ctrlIssued.token;

    // 1) Initialize bmc1_ session to obtain signed Mcp-Session-Id (consumes 1/6 MCP quota)
    const initRes = await request(rlApp)
      .post('/api/mist/mcp')
      .set('Authorization', `Bearer ${bmcToken}`)
      .send({ jsonrpc: '2.0', id: 0, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '1' } } });
    expect(initRes.status, JSON.stringify(initRes.body)).toBe(200);
    const mcpSessionId = initRes.headers['mcp-session-id'] as string;
    expect(mcpSessionId).toBeTruthy();

    // 2) MCP protocol check runs BEFORE taskSessionActor/pulseTaskSession/reserveAgentTaskRequest (consumes 2/6)
    const taskSessionSpy = vi.spyOn(repo, 'taskSessionActor');
    const pulseSpy = vi.spyOn(repo, 'pulseTaskSession');
    const reserveSpy = vi.spyOn(repo, 'reserveAgentTaskRequest');
    const badProto = await request(rlApp)
      .post('/api/mist/mcp')
      .set('Authorization', `Bearer ${bmcToken}`)
      .set('Mcp-Session-Id', mcpSessionId)
      .set('MCP-Protocol-Version', '1999-01-01')
      .send({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'bambook_query', arguments: { type: 'order' } } })
      .expect(400);
    expect(badProto.body.error.code).toBe('MCP_PROTOCOL_UNSUPPORTED');
    expect(taskSessionSpy).not.toHaveBeenCalled();
    expect(pulseSpy).not.toHaveBeenCalled();
    expect(reserveSpy).not.toHaveBeenCalled();

    // 3) MCP protocol 2025-03-26 omits structuredContent & claims worker lease (3/6); default keeps structuredContent (4/6)
    const ok1 = await request(rlApp)
      .post('/api/mist/mcp')
      .set('Authorization', `Bearer ${bmcToken}`)
      .set('Mcp-Session-Id', mcpSessionId)
      .set('MCP-Protocol-Version', '2025-03-26')
      .send({ jsonrpc: '2.0', id: 10, method: 'tools/call', params: { name: 'bambook_query', arguments: { type: 'order' } } })
      .expect(200);
    expect(ok1.body.result.content[0].text).toBeTruthy();
    expect(ok1.body.result.structuredContent).toBeUndefined();

    const ok2 = await request(rlApp)
      .post('/api/mist/mcp')
      .set('Authorization', `Bearer ${bmcToken}`)
      .set('Mcp-Session-Id', mcpSessionId)
      .send({ jsonrpc: '2.0', id: 11, method: 'tools/call', params: { name: 'bambook_task', arguments: { action: 'status' } } })
      .expect(200);
    expect(ok2.body.result.structuredContent).toBeDefined();

    // 4) DELETE /mcp releases active bmc1_ worker lease back to queued and revokes Mcp-Session-Id (5/6)
    const releaseSpy = vi.spyOn(repo, 'releaseTaskSession');
    await request(rlApp)
      .delete('/api/mist/mcp')
      .set('Authorization', `Bearer ${bmcToken}`)
      .set('Mcp-Session-Id', mcpSessionId)
      .expect(204);
    expect(releaseSpy).toHaveBeenCalledTimes(1);
    const taskAfterDelete = await repo.getAgentTask(ownerActor, ws.id, createdTask.id);
    expect(taskAfterDelete.state).toBe('queued');

    // Subsequent call with the revoked Mcp-Session-Id is rejected with 401 AGENT_TASK_SESSION_INVALID
    const revokedRes = await request(rlApp)
      .post('/api/mist/mcp')
      .set('Authorization', `Bearer ${bmcToken}`)
      .set('Mcp-Session-Id', mcpSessionId)
      .send({ jsonrpc: '2.0', id: 13, method: 'tools/call', params: { name: 'bambook_task', arguments: { action: 'status' } } })
      .expect(401);
    expect(revokedRes.body.error.code).toBe('AGENT_TASK_SESSION_INVALID');

    // 5) Re-initialize (6/6) -> 7th MCP call hits 429 BEFORE taskSessionActor/pulseTaskSession/reserveAgentTaskRequest
    const init2 = await request(rlApp)
      .post('/api/mist/mcp')
      .set('Authorization', `Bearer ${bmcToken}`)
      .send({ jsonrpc: '2.0', id: 14, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '1' } } })
      .expect(200);
    const mcpSessionId2 = init2.headers['mcp-session-id'] as string;
    const callsBefore429 = {
      session: taskSessionSpy.mock.calls.length,
      pulse: pulseSpy.mock.calls.length,
      reserve: reserveSpy.mock.calls.length,
    };
    const mcp429 = await request(rlApp)
      .post('/api/mist/mcp')
      .set('Authorization', `Bearer ${bmcToken}`)
      .set('Mcp-Session-Id', mcpSessionId2)
      .send({ jsonrpc: '2.0', id: 15, method: 'tools/call', params: { name: 'bambook_query', arguments: { type: 'order' } } })
      .expect(429);
    expect(mcp429.body.error.code).toBe('MIST_MCP_RATE_LIMITED');
    expect(taskSessionSpy.mock.calls.length).toBe(callsBefore429.session);
    expect(pulseSpy.mock.calls.length).toBe(callsBefore429.pulse);
    expect(reserveSpy.mock.calls.length).toBe(callsBefore429.reserve);

    // 4) Authorization: Bearer bmt1_ is recognized as task credential (returns 401 invalid task credential, not ignored as human JWT)
    // Also exercises per-IP invalid agent credential rate limit (2/min -> 3rd gets 429) without hurting valid bms1_ service key
    const bmtFail1 = await request(rlApp)
      .post('/api/mist/mcp')
      .set('Authorization', 'Bearer bmt1_invalid_fake_token')
      .send({ jsonrpc: '2.0', id: 20, method: 'tools/list' })
      .expect(401);
    expect(bmtFail1.body.error.code).toContain('AGENT_TASK');
    await request(rlApp)
      .post('/api/mist/mcp')
      .set('Authorization', 'Bearer bmt1_invalid_fake_token_2')
      .send({ jsonrpc: '2.0', id: 21, method: 'tools/list' })
      .expect(401);
    const authFail429 = await request(rlApp)
      .post('/api/mist/mcp')
      .set('Authorization', 'Bearer bmt1_invalid_fake_token_3')
      .send({ jsonrpc: '2.0', id: 22, method: 'tools/list' })
      .expect(429);
    expect(authFail429.body.error.code).toBe('MIST_AGENT_AUTH_RATE_LIMITED');
    // Valid service key format confirmed
    expect(serviceKey).toContain('bma1_');

    // 5) Tombstoned SSE fast close: connect immediately after tombstone (without snapshot) converges immediately without 15s wait
    const sseTask = await repo.createAgentTask(ownerActor, ws.id, {
      requestId: 'task-w5-sse',
      identityId,
      name: '墓碑快收束测试',
      instructions: '核对',
    });
    const streamKey = `${ws.id}:${sseTask.id}`;
    platformTaskStream.complete(streamKey, 'succeeded');
    // Simulate terminal task in DB and verify SSE ends immediately (< 1s)
    const getSpy = vi.spyOn(repo, 'getAgentTask').mockResolvedValueOnce({ ...sseTask, state: 'succeeded', result: '已完成' } as any);
    const srv = http.createServer(rlApp);
    await new Promise<void>(resolve => srv.listen(0, '127.0.0.1', resolve));
    const port = (srv.address() as AddressInfo).port;
    const t0 = Date.now();
    try {
      const sseBody = await new Promise<string>((resolve, reject) => {
        const reqHttp = http.get(`http://127.0.0.1:${port}${base}/agent-tasks/${sseTask.id}/stream`, { headers: { 'x-test-user': 'owner' } }, resHttp => {
          let buf = '';
          resHttp.on('data', chunk => { buf += chunk.toString(); });
          resHttp.on('end', () => resolve(buf));
          resHttp.on('error', reject);
        });
        reqHttp.on('error', reject);
      });
      expect(Date.now() - t0).toBeLessThan(1500);
      expect(sseBody).toContain('event: done');
      expect(getSpy).toHaveBeenCalled();
    } finally {
      closeActiveStreams();
      await new Promise<void>(resolve => srv.close(() => resolve()));
    }
  });
});
