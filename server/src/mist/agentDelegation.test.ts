import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHmac,randomUUID } from 'node:crypto';
import { createMistLocalRuntime, mistLocalPublicUser } from './local';
import { createMistServer } from './server';
import { AGENT_DELEGATION_HEADER as HEADER, AGENT_DELEGATION_TTL_MS, WORK_ASSISTANT_CEILING, agentRouteAllowed, createAgentDelegation } from './agentDelegation';
import { AGENT_OBJECT_TYPES, agentCatalog, agentGet, agentQuery, agentRelated } from './agentRead';
import { hasScope } from '../auth/permissionService';
import { MistApiError } from './errors';
import type { TokenPayload } from '../auth/service';

let directory: string;
beforeEach(async () => {
  directory = await fs.mkdtemp(path.join(os.tmpdir(), 'mist-agent-'));
  vi.stubEnv('MIST_LOCAL_WORKSPACE', '1'); vi.stubEnv('NODE_ENV', 'test');
});
afterEach(async () => { vi.unstubAllEnvs(); await fs.rm(directory, { recursive: true, force: true }); });
const W = '/api/mist/workspaces/';
const actor = (id = 'local-operator'): TokenPayload => ({ ...mistLocalPublicUser(id), userId: id } as TokenPayload);
async function clientFor(app: any, profileId = 'local-sales') {
  const client = request.agent(app);
  const initial = await client.get('/api/mist/session').expect(200);
  await client.post('/api/mist/session').send({ profileId }).expect(200);
  return { client, cookieName: initial.headers['set-cookie'][0].split('=')[0] };
}
async function issue(client: any,workspaceId?:string) { const id=workspaceId??(await client.get(W+'default').expect(200)).body.workspace.id;return (await client.post('/api/mist/agent/delegations').send({workspaceId:id,id:randomUUID()}).expect(201)).body; }

describe('短期委托的签名、上限和身份隔离', () => {
  it('reproduces a registered credential when JSON persistence reorders its keys',()=>{
    const d=createAgentDelegation({rootSecret:()=> 'canonical-test-secret',resolve:id=>actor(id)}),payload=d.prepareManaged(actor(),randomUUID(),randomUUID(),'read');
    const reordered=Object.fromEntries(Object.entries(payload).reverse()) as typeof payload;
    expect(d.signManaged(reordered).token).toBe(d.signManaged(payload).token);
  });
  it('uses a purpose-derived key, a two-hour lifetime and read-only ceiling even for a wildcard owner', async () => {
    let now = 1_800_000_000_000;
    const d = createAgentDelegation({ rootSecret: () => 'root-secret', resolve: id => actor(id), now: () => now });
    const issued = d.issue(actor());
    const payload = d.verify(issued.token);
    expect(payload).toMatchObject({ v: 1, kind: 'mist-agent', sub: 'local-operator', sid: issued.sessionId, iat: now, exp: now + AGENT_DELEGATION_TTL_MS });
    expect(issued.ceiling).toEqual(WORK_ASSISTANT_CEILING);
    expect(issued.ceiling).toContain('vouchers:write'); // Existing bank-account read boundary, not permission to execute.
    expect(issued.mode).toBe('read');
    expect(issued.ceiling).not.toContain('*'); expect(issued.ceiling).toContain('ai:chat'); // Read projection for assistant drafts; mode/route guards still reject execution.
    const agent = await d.authenticate(issued.token);
    expect(agent).toMatchObject({ actorKind: 'agent', agentSessionId: issued.sessionId, permissionCeiling: issued.ceiling });
    expect(hasScope(agent, 'products:read')).toBe(true); expect(hasScope(agent, 'products:write')).toBe(false);
    expect(() => d.issue(agent)).toThrow(/不能自行续签/);
    expect(d.issue({ ...actor(), permissionCeiling: ['orders:read', 'products:write'] }).ceiling).toEqual(['orders:read']);
    const [data] = issued.token.split('.');
    expect(createHmac('sha256', 'root-secret').update(data).digest('base64url')).not.toBe(issued.token.split('.')[1]);
    expect(() => d.verify(data + '.forged')).toThrow(/签名/);
    now += AGENT_DELEGATION_TTL_MS;
    expect(() => d.verify(issued.token)).toThrow(/过期/);
  });

  it('rejects malformed signed payloads, future or reversed lifetimes and another signing root', () => {
    const root = 'root', now = 1_800_000_000_000;
    const d = createAgentDelegation({ rootSecret: () => root, resolve: id => actor(id), now: () => now });
    const sign = (payload: unknown) => {
      const data = Buffer.from(JSON.stringify(payload)).toString('base64url');
      const key = createHmac('sha256', root).update('bambook-mist-agent-delegation/v1').digest();
      return data + '.' + createHmac('sha256', key).update(data).digest('base64url');
    };
    const good = d.verify(d.issue(actor()).token);
    for (const bad of [null, [], {}, { ...good, sid: '' }, { ...good, ceil: ['*'] }, { ...good, ceil: ['orders:write'] }, { ...good, exp: good.iat }, { ...good, iat: now + 60_000, exp: now + 120_000 }]) expect(() => d.verify(sign(bad))).toThrow();
    const other = createAgentDelegation({ rootSecret: () => 'other-root', resolve: id => actor(id), now: () => now });
    expect(() => other.verify(d.issue(actor()).token)).toThrow(/签名/);
    for (const token of ['', 'a.b.c', 'x'.repeat(4097)]) expect(() => d.verify(token)).toThrow();
  });

  it('allows only exact read routes, not writes or normal workspace / file / subscription APIs', () => {
    expect(agentRouteAllowed('GET', '/workspaces')).toBe(true);
    expect(agentRouteAllowed('GET', '/workspaces/w/agent/objects/order/o/related')).toBe(true);
    expect(agentRouteAllowed('POST', '/mcp')).toBe(true);
    expect(agentRouteAllowed('GET', '/mcp')).toBe(true);
    expect(agentRouteAllowed('DELETE', '/mcp')).toBe(true);
    expect(agentRouteAllowed('DELETE', '/mcp/')).toBe(true);
    for (const [method, route] of [['POST', '/agent/delegations'], ['POST', '/workspaces/w/commands'], ['GET', '/workspaces/w'], ['DELETE', '/workspaces/w'], ['DELETE', '/workspaces/w/agent-automations/a'], ['GET', '/workspaces/w/files/f'], ['GET', '/ai/subscriptions'], ['GET', '/workspaces/w/agent/query/extra']]) expect(agentRouteAllowed(method, route)).toBe(false);
  });
});

describe('工作助手读取接口（现有岗位与公司权限）', () => {
  it('requires a personal session plus current ai:chat, and accepts no client-supplied scope or identity', async () => {
    const local = createMistLocalRuntime({ directory });
    const app = createMistServer(undefined, { local });
    await request(app).post('/api/mist/agent/delegations').send({}).expect(401);
    const { client } = await clientFor(app);
    await client.post('/api/mist/agent/delegations').send({ userId: 'local-operator', ceiling: ['*'] }).expect(400);
    const noAi = { ...local, authorize: async (db: any, prior: TokenPayload, permission?: string | null) => {
      const current = await local.authorize(db, prior);
      current.permissions = current.permissions?.filter(p => p !== 'ai:chat');
      if (permission && !hasScope(current, permission as any)) throw new MistApiError('FORBIDDEN', '无助手权限', 403);
      return current;
    } };
    const blocked = await clientFor(createMistServer(undefined, { local: noAi }));
    await blocked.client.post('/api/mist/agent/delegations').send({}).expect(403);
  });

  it('rejects tampered and expired tokens, never treating delegation as a Bearer or local cookie', async () => {
    let now = Date.now();
    const local = createMistLocalRuntime({ directory, now: () => now });
    const app = createMistServer(undefined, { local });
    const { client, cookieName } = await clientFor(app);
    const ws = (await client.get(W + 'default').expect(200)).body.workspace;
    const { delegation: d } = await issue(client);
    const endpoint = W + ws.id + '/agent/query';
    await request(app).get(endpoint).set(HEADER, d.token).expect(200);
    await request(app).get(endpoint).set(HEADER, d.token.slice(0, -1)).expect(401);
    await request(app).get(endpoint).set('Authorization', 'Bearer ' + d.token).expect(401);
    await request(app).get(endpoint).set('Cookie', `${cookieName}=${d.token}`).expect(401);
    // 即使附有有效本人 Cookie，委托头仍有更窄的优先级，不能退回本人身份。
    await client.get(endpoint).set(HEADER, 'broken').expect(401);
    now += AGENT_DELEGATION_TTL_MS;
    const expired = await request(app).get(endpoint).set(HEADER, d.token).expect(401);
    expect(expired.body.error.code).toBe('AGENT_DELEGATION_EXPIRED');
    const renewed = await issue(client);
    expect(renewed.delegation.token).not.toBe(d.token);
    await request(app).get(endpoint).set(HEADER, renewed.delegation.token).expect(200);
  });

  it('refuses every non-read surface and keeps the local cross-site guard', async () => {
    const app = createMistServer(undefined, { local: createMistLocalRuntime({ directory }) });
    const { client } = await clientFor(app);
    const ws = (await client.get(W + 'default').expect(200)).body.workspace;
    const { delegation: d } = await issue(client);
    for (const route of [W + ws.id + '/commands', W + ws.id + '/members', '/api/mist/agent/delegations', '/api/mist/ai/subscriptions/chatgpt/login']) await client.post(route).set(HEADER, d.token).send({}).expect(403);
    for (const route of [W + ws.id, W + ws.id + '/files/f', '/api/mist/ai/subscriptions', '/api/mist/ai/platform-model']) await client.get(route).set(HEADER, d.token).expect(403);
    await request(app).get(W + ws.id + '/agent/query').set(HEADER, d.token).set('Origin', 'https://untrusted.example').expect(403);
    const list = await request(app).get('/api/mist/workspaces').set(HEADER, d.token).expect(200);
    expect(list.headers['cache-control']).toBe('private, no-store');
    // 委托只拿到公司标识与版本，不含 state / 成员等完整内容。
    expect(list.body.workspaces.length).toBeGreaterThan(0);
    for (const w of list.body.workspaces) expect(Object.keys(w).sort()).toEqual(['id', 'name', 'revision']);
    // 本地会话入口在 Mist router 之前，也不能用委托头读取、续签或切换本人会话。
    for (const call of [request(app).get('/api/mist/session'), request(app).post('/api/mist/session').send({ profileId: 'local-finance' })]) {
      const denied = await call.set(HEADER, d.token).expect(403);
      expect(denied.body.error.code).toBe('AGENT_FORBIDDEN');
      expect(denied.headers['set-cookie']).toBeUndefined();
      expect(denied.headers['cache-control']).toBe('private, no-store');
    }
    // 普通本人会话的既有行为不回归：Cookie 仍能读取完整公司列表与本人会话。
    const own = (await client.get('/api/mist/workspaces').expect(200)).body.workspaces;
    expect(own.some((w: any) => w.state !== undefined || Object.keys(w).length > 3)).toBe(true);
    expect((await client.get('/api/mist/session').expect(200)).body.user.id).toBe('local-sales');
  });

  it.each(['local-sales', 'local-finance', 'local-qc'])('%s only reads its own allowed object types, with working get / expand references', async profileId => {
    const app = createMistServer(undefined, { local: createMistLocalRuntime({ directory }) });
    const { client } = await clientFor(app, profileId);
    const ws = (await client.get(W + 'default').expect(200)).body.workspace;
    const { delegation: d, readable } = await issue(client);
    const endpoint = W + ws.id + '/agent/';
    const allowed = agentCatalog(actor(profileId)).map(t => t.type);
    expect(readable.map((t: any) => t.type)).toEqual(allowed);
    if (profileId === 'local-qc') { expect(allowed).not.toContain('invoice'); expect(allowed).not.toContain('risk'); }
    const legacy = (await request(app).get(endpoint + 'query').query({ limit: 20 }).set(HEADER, d.token).expect(200)).body;
    expect(legacy.readableTypes).toEqual(allowed.filter(type=>!['email_draft','email_send'].includes(type)));
    const all = (await request(app).get(endpoint + 'query').query({ limit: 20, includeMailRecords:'1' }).set(HEADER, d.token).expect(200)).body;
    expect(all.workspace).toEqual({ id: ws.id, name: ws.name, revision: ws.revision });
    expect(all.readableTypes).toEqual(allowed);
    expect(all.results.every((r: any) => allowed.includes(r.type))).toBe(true);
    for (const t of AGENT_OBJECT_TYPES) {
      const queried = await request(app).get(endpoint + 'query').query({ type: t.type, limit: 1 }).set(HEADER, d.token).expect(allowed.includes(t.type) ? 200 : 403);
      if (!allowed.includes(t.type)) { await request(app).get(endpoint + `objects/${t.type}/hidden`).set(HEADER, d.token).expect(403); continue; }
      const first = queried.body.results[0];
      if (!first) continue;
      expect(first).toMatchObject({ type: t.type, id: expect.any(String), label: expect.any(String) });
      const detail = (await request(app).get(endpoint + `objects/${t.type}/${encodeURIComponent(first.id)}`).set(HEADER, d.token).expect(200)).body.object;
      expect(detail).toMatchObject({ id: first.id, type: t.type, link: first.link, data: { id: first.id } });
      if (first.link) expect(new URL(first.link).searchParams.get('view')).toBe(t.view);
    }
    const firstOrder = (await request(app).get(endpoint + 'query?type=order').set(HEADER, d.token).expect(200)).body.results[0];
    expect(firstOrder.link).toContain('bambook://open?view=orders%2Fdetail&id=');
    const expanded = (await request(app).get(endpoint + `objects/order/${firstOrder.id}/related`).set(HEADER, d.token).expect(200)).body.object;
    expect(expanded.related.length).toBeGreaterThan(0);
    expect(expanded.related.every((r: any) => allowed.includes(r.type) && ['references', 'referenced_by'].includes(r.relation))).toBe(true);
    await request(app).get(endpoint + 'objects/order/missing').set(HEADER, d.token).expect(404);
    await request(app).get(endpoint + 'query?type=unsupported').set(HEADER, d.token).expect(400);
    await request(app).get(endpoint + 'query?limit=0').set(HEADER, d.token).expect(400);
  });

  it('rechecks workspace membership and account scopes on each read instead of trusting the issued snapshot', async () => {
    const local = createMistLocalRuntime({ directory });
    let denyInvoices = false;
    const runtime = { ...local, authorize: async (db: any, prior: TokenPayload, permission?: string | null) => {
      const a = await local.authorize(db, prior, permission);
      if (denyInvoices) a.permissions = a.permissions?.filter(p => p !== 'invoices:read');
      return a;
    } };
    const app = createMistServer(undefined, { local: runtime });
    const sales = (await clientFor(app)).client, qc = (await clientFor(app, 'local-qc')).client;
    let ws = (await sales.get(W + 'default').expect(200)).body.workspace;
    await qc.get(W+'default').expect(200);
    const salesToken = (await issue(sales)).delegation.token, qcToken = (await issue(qc)).delegation.token;
    const endpoint = W + ws.id + '/agent/query';
    await request(app).get(endpoint + '?type=invoice').set(HEADER, salesToken).expect(200);
    denyInvoices = true;
    await request(app).get(endpoint + '?type=invoice').set(HEADER, salesToken).expect(403);
    await request(app).get(endpoint).set(HEADER, qcToken).expect(404);
    const membership = (action: string, requestId: string) => sales.post(W + ws.id + '/members').send({ action, requestId, expectedRevision: ws.revision, account: 'local-qc' });
    ws = (await membership('add', 'add-qc').expect(200)).body.workspace;
    await request(app).get(endpoint + '?type=order').set(HEADER, qcToken).expect(404);
    const sharedToken=(await issue(qc,ws.id)).delegation.token;
    await request(app).get(endpoint + '?type=order').set(HEADER, sharedToken).expect(200);
    ws = (await membership('remove', 'remove-qc').expect(200)).body.workspace;
    await request(app).get(endpoint).set(HEADER, sharedToken).expect(404);
  });
});

it('bounds text, image and result sizes without losing stable object links; relation expansion uses reference fields only', () => {
  const owner = actor();
  const state = { orders: Array.from({ length: 100 }, (_, i) => ({ id: 'o-' + i, code: 'SO-' + i, customerId: 'c1', notes: 'x'.repeat(25_000), img: 'data:image/png;base64,SECRET', nested: { data: 'data:image/png;base64,SECRET' } })), customers: [{ id: 'c1', name: '客户一' }, { id: 'not-a-relation', name: 'o-0' }] } as any;
  const query = agentQuery(state, owner, { type: 'order', limit: 100 });
  expect(query.total).toBe(100); expect(query.results.length).toBeLessThanOrEqual(20); expect(query.truncated).toBe(true);
  expect(JSON.stringify(query).length).toBeLessThan(24_000);
  expect(agentQuery(state, owner, { type: 'order', q: 'SO-99' }).results[0].id).toBe('o-99');
  const got = agentGet(state, owner, 'order', 'o-0');
  expect(JSON.stringify(got)).not.toContain('SECRET'); expect(JSON.stringify(got).length).toBeLessThan(17_000);
  expect(got.link).toBe('bambook://open?view=orders%2Fdetail&id=o-0');
  const related = agentRelated(state, owner, 'order', 'o-0');
  expect(related.related.map(r => r.id)).toEqual(['c1']);
  expect(() => agentQuery(state, owner, { q: [] })).toThrow(/查询文字/);
});

it('lists the visible attachments a record references, including nested confirmations and lines, and nothing else', () => {
  const owner = actor();
  const state = { files: [{ id: 'f1', name: '合同.docx', mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', size: 10, storageKey: 'k1', createdAt: '' }, { id: 'f2', name: 'PL.xlsx', mimeType: 'x', size: 20, storageKey: 'k2', createdAt: '' }, { id: 'f3', name: '他单.pdf', mimeType: 'application/pdf', size: 30, storageKey: 'k3', createdAt: '' }],
    orders: [{ id: 'o1', code: 'SO-1', fileIds: ['f1', 'gone'], lines: [{ id: 'l1', confirmationFileIds: ['f2', 'f1'] }] }, { id: 'o2', code: 'SO-2', fileIds: ['f3'] }, { id: 'o3', code: 'SO-3' }] } as any;
  const got = agentGet(state, owner, 'order', 'o1');
  expect(got.attachments).toEqual([{ fileId: 'f1', name: '合同.docx', mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', size: 10 }, { fileId: 'f2', name: 'PL.xlsx', mimeType: 'x', size: 20 }]);
  expect(JSON.stringify(got.attachments)).not.toContain('storageKey');
  expect(agentGet(state, owner, 'order', 'o3').attachments).toBeUndefined();
});

it('exposes receipts and the payable chain so an Agent can find ids for settlement, payment and refund commands', () => {
  const state = {
    fulfillment: { purchases: [{ id: 'po1', code: 'PO-1', supplierId: 's1' }], receipts: [{ id: 'rc1', purchaseId: 'po1', quantity: 2380, rejected: 20 }] },
    market: { suppliers: [{ id: 's1', code: 'SUP-1' }] },
    payables: { settlements: [{ id: 'st1', code: 'ST-1', purchaseId: 'po1' }], bills: [{ id: 'b1', code: 'AP-1', supplierId: 's1', lines: [{ purchaseId: 'po1', settlementId: 'st1', amount: 1 }] }], plans: [{ id: 'pl1', code: 'PP-1', purchaseId: 'po1' }],
      requests: [{ id: 'r1', code: 'PR-1', purpose: 'bill', lines: [{ billId: 'b1', amount: 1 }] }], payments: [{ id: 'p1', code: 'PAY-1' }], allocations: [], prepaymentMoves: [{ id: 'm1', code: 'PM-1', purchaseId: 'po1' }] },
  } as any;
  const owner = actor();
  for (const type of ['receipt', 'payable_settlement', 'payable_bill', 'payment_plan', 'payment_request', 'supplier_payment', 'prepayment_move']) expect(agentQuery(state, owner, { type }).total, type).toBe(1);
  expect(agentGet(state, owner, 'receipt', 'rc1').link).toBe('bambook://open?view=procurement&id=po1');
  for(const [type,id] of [['payable_settlement','st1'],['payable_bill','b1'],['payment_plan','pl1'],['payment_request','r1'],['supplier_payment','p1']]){
    const link=new URL(agentGet(state,owner,type,id).link!);expect(link.searchParams.get('view')).toBe('payment-vouchers');expect(link.searchParams.get('section')).toBe('payables');expect(link.searchParams.get('id')).toBe(id);
  }
  expect(agentGet(state,owner,'prepayment_move','m1').link).toBe('bambook://open?view=procurement&id=po1');
  // 票据通过明细行引用采购合同；付款申请通过明细行引用票据。
  expect(agentRelated(state, owner, 'purchase', 'po1').related.map(r => r.label).sort()).toEqual(['AP-1', 'PM-1', 'PP-1', 'ST-1', 'SUP-1', 'rc1'].sort());
  expect(agentRelated(state, owner, 'payable_bill', 'b1').related.map(r => r.label).sort()).toEqual(['PO-1', 'PR-1', 'ST-1', 'SUP-1'].sort());
  // 无应付读权限的岗位不能按类型读取。
  expect(() => agentQuery(state, actor('local-qc'), { type: 'payable_bill' })).toThrow(/无权读取/);
});

describe('hydrateServiceActor 保留真实授权并严守上限与租户边界', () => {
  const makeRawServiceActor = (overrides: Partial<TokenPayload & Record<string, any>> = {}) => ({
    userId: 'owner-1',
    companyId: 'company-raw',
    roles: [],
    permissions: [],
    departmentIds: [],
    authorizationLoaded: true,
    permissionCeiling: ['orders:read', 'products:read'],
    credentialVersion: 'cred-raw',
    iat: 1_700_000_123,
    actorKind: 'agent' as const,
    agentMode: 'operate' as const,
    agentSessionId: 'identity-1',
    agentWorkspaceId: 'ws-1',
    agentIdentity: { id: 'identity-1', name: 'Read Agent' },
    agentServiceLease: { id: 'identity-1', workspaceId: 'ws-1', hash: 'h1', ownerId: 'owner-1', issuedAt: 1_700_000_123_000, expiresAt: 1_700_009_999_000 },
    ...overrides,
  });

  it('preserves resolved grants while strictly keeping raw ceiling, tenant, credentialVersion, iat and agent leases', async () => {
    const resolved: TokenPayload = {
      userId: 'owner-1',
      companyId: 'company-resolved',
      roles: ['sales'],
      permissions: ['orders:read', 'finance:write'],
      departmentIds: ['dept-1'],
      authorizationLoaded: true,
      credentialVersion: 'cred-resolved',
      iat: 1_600_000_000,
    } as TokenPayload;
    const d = createAgentDelegation({ rootSecret: () => 'hydrate-secret', resolve: () => resolved });
    const raw = makeRawServiceActor();
    const hydrated = await d.hydrateServiceActor(raw);

    expect(hydrated.roles).toEqual(['sales']);
    expect(hydrated.permissions).toEqual(['orders:read', 'finance:write']);
    expect(hydrated.departmentIds).toEqual(['dept-1']);
    expect(hydrated.authorizationLoaded).toBe(true);
    expect(hydrated.companyId).toBe('company-raw');
    expect(hydrated.credentialVersion).toBe('cred-raw');
    expect(hydrated.iat).toBe(1_700_000_123);
    expect(hydrated.agentIdentity).toEqual({ id: 'identity-1', name: 'Read Agent' });
    expect(hydrated.agentServiceLease).toEqual(raw.agentServiceLease);
    expect(hydrated.permissionCeiling).toEqual(['orders:read', 'products:read']);
    expect(hydrated.permissionCeiling).not.toBe(raw.permissionCeiling);
    // Effective grants are bounded by raw.permissionCeiling and cannot gain ungranted scopes.
    expect(hasScope(hydrated, 'orders:read')).toBe(true);
    expect(hasScope(hydrated, 'products:read')).toBe(false);
    expect(hasScope(hydrated, 'finance:write')).toBe(false);
  });

  it('keeps personal-workspace undefined companyId even when key is omitted and intersects ceilings symmetrically', async () => {
    const resolvedBase = (permissionCeiling?: string[]): TokenPayload => ({
      userId: 'owner-1',
      companyId: 'company-resolved',
      roles: ['sales'],
      permissions: ['orders:read', 'products:read', 'finance:write'],
      departmentIds: [],
      authorizationLoaded: true,
      ...(permissionCeiling !== undefined ? { permissionCeiling } : {}),
    } as TokenPayload);

    // Omitted (deleted) companyId on raw must NOT fall back to resolved.companyId
    const rawNoCompany = makeRawServiceActor();
    delete (rawNoCompany as Record<string, unknown>).companyId;
    const dOmitted = createAgentDelegation({ rootSecret: () => 'hydrate-secret', resolve: () => resolvedBase(['orders:read']) });
    const hydratedOmitted = await dOmitted.hydrateServiceActor(rawNoCompany);
    expect(hydratedOmitted.companyId).toBeUndefined();
    expect(hydratedOmitted.permissionCeiling).toEqual(['orders:read']);
    expect(hasScope(hydratedOmitted, 'orders:read')).toBe(true);
    expect(hasScope(hydratedOmitted, 'products:read')).toBe(false);

    // Symmetric permissionCeiling matrix
    const cases: Array<{ name: string; rawCeil?: string[]; resolvedCeil?: string[]; expected?: string[] }> = [
      { name: '* x specific', rawCeil: ['*'], resolvedCeil: ['orders:read'], expected: ['orders:read'] },
      { name: 'specific x *', rawCeil: ['orders:read', 'products:read'], resolvedCeil: ['*'], expected: ['orders:read', 'products:read'] },
      { name: '* x []', rawCeil: ['*'], resolvedCeil: [], expected: [] },
      { name: 'undefined x specific', rawCeil: undefined, resolvedCeil: ['orders:read'], expected: ['orders:read'] },
      { name: 'specific x undefined', rawCeil: ['orders:read'], resolvedCeil: undefined, expected: ['orders:read'] },
      { name: 'undefined x undefined', rawCeil: undefined, resolvedCeil: undefined, expected: undefined },
    ];
    for (const c of cases) {
      const d = createAgentDelegation({ rootSecret: () => 'hydrate-secret', resolve: () => resolvedBase(c.resolvedCeil) });
      const raw = makeRawServiceActor();
      if (c.rawCeil === undefined) delete (raw as Record<string, unknown>).permissionCeiling;
      else raw.permissionCeiling = c.rawCeil;
      const hydrated = await d.hydrateServiceActor(raw);
      expect(hydrated.permissionCeiling, c.name).toEqual(c.expected);
    }
  });

  it('strips forged non-whitelisted authority fields from raw and keeps resolved identity authoritative', async () => {
    const resolved: TokenPayload = {
      userId: 'owner-1',
      companyId: 'company-resolved',
      roles: ['sales'],
      roleIds: ['role-sales'],
      permissions: ['orders:read'],
      departmentIds: ['dept-real'],
      globalBusinessScope: false,
      businessAttributes: ['real-attr'],
      grantedPermissions: ['orders:read'],
      platformOnly: false,
      authorizationLoaded: true,
    } as TokenPayload;
    const d = createAgentDelegation({ rootSecret: () => 'hydrate-secret', resolve: () => resolved });
    const forgedRaw = makeRawServiceActor({
      roles: ['admin'],
      roleIds: ['role-super-admin'],
      permissions: ['*'],
      departmentIds: ['dept-forged'],
      globalBusinessScope: true,
      businessAttributes: ['forged-attr'],
      grantedPermissions: ['*'],
      platformOnly: true,
      platformCompany: { companyId: 'company-other', companyName: 'Other' },
      isPlatformAdmin: true,
    });
    const hydrated = await d.hydrateServiceActor(forgedRaw);
    expect(hydrated.roles).toEqual(['sales']);
    expect(hydrated.roleIds).toEqual(['role-sales']);
    expect(hydrated.permissions).toEqual(['orders:read']);
    expect(hydrated.departmentIds).toEqual(['dept-real']);
    expect(hydrated.globalBusinessScope).toBe(false);
    expect(hydrated.businessAttributes).toEqual(['real-attr']);
    expect(hydrated.grantedPermissions).toEqual(['orders:read']);
    expect(hydrated.platformOnly).toBe(false);
    expect(hydrated.platformCompany).toBeUndefined();
    expect((hydrated as Record<string, unknown>).isPlatformAdmin).toBeUndefined();
    expect(hasScope(hydrated, 'orders:read')).toBe(true);
    expect(hasScope(hydrated, 'products:read')).toBe(false);
  });

  it('fails closed when raw/resolved account is missing, mismatched, empty or unloaded even if raw carries elevated grants', async () => {
    const missing = createAgentDelegation({ rootSecret: () => 'hydrate-secret', resolve: () => null as any });
    await expect(missing.hydrateServiceActor({} as any)).rejects.toMatchObject({ status: 401 });
    await expect(missing.hydrateServiceActor(makeRawServiceActor())).rejects.toMatchObject({ status: 401 });

    const mismatched = createAgentDelegation({
      rootSecret: () => 'hydrate-secret',
      resolve: () => ({ userId: 'other-user', roles: ['admin'], permissions: ['*'], departmentIds: [], authorizationLoaded: true }),
    });
    await expect(mismatched.hydrateServiceActor(makeRawServiceActor())).rejects.toMatchObject({ status: 401 });

    const disabledOrEmpty = createAgentDelegation({
      rootSecret: () => 'hydrate-secret',
      resolve: () => ({ userId: 'owner-1', roles: [], permissions: [], departmentIds: [], authorizationLoaded: false }),
    });
    const hydrated = await disabledOrEmpty.hydrateServiceActor(makeRawServiceActor({
      roles: ['admin'],
      permissions: ['*'],
      departmentIds: ['dept-forged'],
      authorizationLoaded: true,
    }));
    expect(hydrated.roles).toEqual([]);
    expect(hydrated.permissions).toEqual([]);
    expect(hydrated.departmentIds).toEqual([]);
    expect(hydrated.authorizationLoaded).toBe(false);
    expect(hasScope(hydrated, 'orders:read')).toBe(false);
  });

  it('W151-P1-3: WORK_ASSISTANT_CEILING allows sensitive:cost/profit only when the delegating actor already holds them (SALES denied, ADMIN/FINANCE allowed)', () => {
    const d = createAgentDelegation({ rootSecret: () => 'w151-secret', resolve: id => actor(id) });
    const sales = actor('local-sales');
    const finance = actor('local-finance');
    const admin = actor('demo-admin');

    const salesPayload = d.prepareManaged(sales, randomUUID(), randomUUID(), 'read');
    expect(salesPayload.ceil).not.toContain('sensitive:cost');
    expect(salesPayload.ceil).not.toContain('sensitive:profit');
    expect(hasScope({ ...sales, permissionCeiling: salesPayload.ceil } as TokenPayload, 'sensitive:cost')).toBe(false);
    expect(hasScope({ ...sales, permissionCeiling: salesPayload.ceil } as TokenPayload, 'sensitive:profit')).toBe(false);

    const financePayload = d.prepareManaged(finance, randomUUID(), randomUUID(), 'read');
    expect(financePayload.ceil).toContain('sensitive:cost');
    expect(financePayload.ceil).toContain('sensitive:profit');

    const adminPayload = d.prepareManaged(admin, randomUUID(), randomUUID(), 'read');
    expect(adminPayload.ceil).toContain('sensitive:cost');
    expect(adminPayload.ceil).toContain('sensitive:profit');
  });
});
