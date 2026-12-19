import express from 'express';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { CodexSubscriptionService } from '../ai/codexSubscription';
import { createPlatformProviderStore, SUBSCRIPTION_SLOT } from '../ai/platformProviders';
import { createMistRouter } from './route';

let dir: string;
let audit: ReturnType<typeof vi.fn>;
const KEY = 'sk-live-secret-9F3A';
const body = { name: 'OpenAI', baseUrl: 'https://api.openai.example.test/v1', model: 'gpt-test', apiKey: KEY };

function app() {
  audit = vi.fn(async () => ({}));
  const prisma = {
    userAccount: { findUnique: async ({ where }: any) => ({ platformRole: where.id === 'platform' ? 'platform_admin' : null, status: 'active', deletedAt: null }) },
    auditLog: { create: audit },
  };
  const a = express();
  a.use(express.json());
  a.use('/api/mist', createMistRouter({
    prisma, repository: {} as any,
    subscriptions: new CodexSubscriptionService({ dir, enabled: false }),
    platformProviders: createPlatformProviderStore({ dir }),
    authenticate: (req, _res, next) => { (req as any).actor = { userId: String(req.headers['x-test-user'] || ''), roles: ['owner'], permissions: ['*'] }; next(); },
  }));
  return a;
}

beforeEach(async () => { dir = await mkdtemp(path.join(tmpdir(), 'bambook-provider-route-')); });
afterEach(async () => { vi.unstubAllGlobals(); await rm(dir, { recursive: true, force: true }); });

describe('platform API provider routes', () => {
  it('rejects company accounts, even a company owner', async () => {
    const server = app();
    expect((await request(server).post('/api/mist/ai/platform-model/providers').set('x-test-user', 'owner').send(body)).status).toBe(403);
    expect((await request(server).get('/api/mist/ai/platform-model').set('x-test-user', 'owner')).status).toBe(403);
    expect(audit).not.toHaveBeenCalled();
  });

  it('lets a platform admin manage providers without ever returning the key', async () => {
    const server = app();
    const created = await request(server).post('/api/mist/ai/platform-model/providers').set('x-test-user', 'platform').send(body);
    expect(created.status).toBe(201);
    expect(created.body.provider).toMatchObject({ name: 'OpenAI', model: 'gpt-test', keyHint: '••••9F3A', enabled: true });
    const id = created.body.provider.id;
    const listed = await request(server).get('/api/mist/ai/platform-model').set('x-test-user', 'platform');
    expect(listed.body.api.order).toEqual([SUBSCRIPTION_SLOT, id]);
    expect(listed.headers['cache-control']).toContain('no-store');
    const updated = await request(server).patch(`/api/mist/ai/platform-model/providers/${id}`).set('x-test-user', 'platform').send({ enabled: false, apiKey: '' });
    expect(updated.body.provider.enabled).toBe(false);
    const ordered = await request(server).put('/api/mist/ai/platform-model/order').set('x-test-user', 'platform').send({ order: [id, SUBSCRIPTION_SLOT] });
    expect(ordered.body.api.order).toEqual([id, SUBSCRIPTION_SLOT]);
    const removed = await request(server).delete(`/api/mist/ai/platform-model/providers/${id}`).set('x-test-user', 'platform');
    expect(removed.body.api.providers).toEqual([]);
    for (const res of [created, listed, updated, ordered, removed]) expect(JSON.stringify(res.body)).not.toContain(KEY);
    expect(audit.mock.calls.map(([arg]: any) => arg.data.action)).toEqual(['platform.ai.provider.create', 'platform.ai.provider.update', 'platform.ai.provider.order', 'platform.ai.provider.delete']);
    expect(JSON.stringify(audit.mock.calls)).not.toContain(KEY);
    expect(audit.mock.calls[1][0].data.detail).toMatchObject({ keyChanged: false, after: { enabled: false, host: 'api.openai.example.test' } });
  });

  it('reports a failed connection test without echoing the key or raw upstream JSON', async () => {
    const server = app();
    const { body: { provider } } = await request(server).post('/api/mist/ai/platform-model/providers').set('x-test-user', 'platform').send(body);
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ error: { message: `Incorrect API key provided: ${KEY}` } }), { status: 401 })));
    const res = await request(server).post(`/api/mist/ai/platform-model/providers/${provider.id}/test`).set('x-test-user', 'platform').send({});
    expect(res.body.ok).toBe(false);
    expect(res.body.error).toBe('接口鉴权失败，请检查 API Key 是否有效或权限是否开通');
    expect(res.body.error).not.toContain(KEY);
    expect(res.body.error).not.toContain('{');
  });

  it('W74-Fix-B: refuses heuristic Chinese error passthrough and never leaks encoded keys in provider test errors', async () => {
    const server = app();
    const specialKey = 'sk-live/key+with=chars';
    const { body: { provider } } = await request(server).post('/api/mist/ai/platform-model/providers').set('x-test-user', 'platform').send({ ...body, apiKey: specialKey });
    const encodedLower = encodeURIComponent(specialKey).replace(/%[0-9A-F]{2}/g, m => m.toLowerCase());
    vi.stubGlobal('fetch', vi.fn(async () => {
      throw new Error(`上游校验失败 ${encodeURIComponent(specialKey)} 与 ${encodedLower}`);
    }));
    const res = await request(server).post(`/api/mist/ai/platform-model/providers/${provider.id}/test`).set('x-test-user', 'platform').send({});
    expect(res.body).toEqual({ ok: false, error: '模型连接测试失败，请检查接口地址、模型名称与 API Key 配置' });
    expect(res.body.error).not.toContain(specialKey);
    expect(res.body.error).not.toContain(encodeURIComponent(specialKey));
    expect(res.body.error).not.toContain(encodedLower);
    expect(res.body.error).not.toContain('上游校验失败');

    // 已知安全提示仍可准确透出
    vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('模型服务未返回有效内容，请稍后重试'); }));
    const knownRes = await request(server).post(`/api/mist/ai/platform-model/providers/${provider.id}/test`).set('x-test-user', 'platform').send({});
    expect(knownRes.body).toEqual({ ok: false, error: '模型服务未返回有效内容，请稍后重试' });
  });

  it('W78-Fix-NeonBE: preserves specific mapped Chinese messages on HTTP 400 and maps HTTP 408 to timeout', async () => {
    const server = app();
    const { body: { provider } } = await request(server).post('/api/mist/ai/platform-model/providers').set('x-test-user', 'platform').send(body);
    const cases: Array<[number, string, string]> = [
      [400, 'InvalidParameter.Model: bad model name', '模型接口地址或模型标识不可用，请检查接口地址与模型配置'],
      [400, 'maximum context_length exceeded', '请求内容超出模型上下文长度限制'],
      [400, 'invalid_api_key provided', '模型服务认证失败，请检查密钥配置'],
      [400, 'some generic bad parameter', '模型服务拒绝了请求参数，请检查模型配置'],
      [408, 'Request Timeout', '连接超时（20 秒内无响应），请检查接口地址与网络连通性'],
    ];
    for (const [status, msg, expected] of cases) {
      vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ error: { message: msg } }), { status })));
      const res = await request(server).post(`/api/mist/ai/platform-model/providers/${provider.id}/test`).set('x-test-user', 'platform').send({});
      expect(res.body).toEqual({ ok: false, error: expected });
    }
  });

  it('W74-Fix-B: rejects single-device revoked platform admin JWTs and fails closed when revocation check errors', async () => {
    let mode: 'revoked' | 'error' | 'ok' = 'revoked';
    const prisma = {
      userAccount: { findUnique: async () => ({ platformRole: 'platform_admin', status: 'active', deletedAt: null }) },
      authSessionRevocation: { findUnique: async () => { if (mode === 'error') throw new Error('db down'); return mode === 'revoked' ? { expiresAt: new Date(Date.now() + 60_000) } : null; } },
      auditLog: { create: vi.fn(async () => ({})) },
    };
    const a = express();
    a.use(express.json());
    a.use('/api/mist', createMistRouter({
      prisma,
      repository: {} as any,
      subscriptions: new CodexSubscriptionService({ dir, enabled: false }),
      platformProviders: createPlatformProviderStore({ dir }),
      authenticate: (req, _res, next) => { (req as any).actor = { userId: 'platform', sessionId: 'sess-1', roles: [], permissions: [] }; next(); },
    }));
    expect((await request(a).get('/api/mist/ai/platform-model')).status).toBe(401);
    mode = 'error';
    expect((await request(a).get('/api/mist/ai/platform-model')).status).toBe(503);
    mode = 'ok';
    expect((await request(a).get('/api/mist/ai/platform-model')).status).toBe(200);
  });

  it('W74-Fix-B: whitelists trusted 4xx error classes in publicError and MCP describe while masking duck-typed fake 4xx errors', async () => {
    const { MistCommandError } = await import('../shared/mistWorkspacePure');
    const { CompanyAccessError } = await import('../auth/companyAccess');
    const { MistApiError } = await import('./errors');
    let nextErr: unknown = new MistCommandError('VALIDATION', '可信业务校验失败', 422);
    const repo = {
      get: async () => { throw nextErr; },
      getForAgent: async () => { throw nextErr; },
    } as any;
    const a = express();
    a.use(express.json());
    a.use('/api/mist', createMistRouter({
      repository: repo,
      authenticate: (req, _res, next) => { (req as any).actor = { userId: 'u1', roles: ['owner'], permissions: ['*'] }; next(); },
    }));

    const cmdRes = await request(a).get('/api/mist/workspaces/w1');
    expect(cmdRes.status).toBe(422);
    expect(cmdRes.body.error.message).toBe('可信业务校验失败');

    nextErr = new CompanyAccessError('COMPANY_ACCESS_DENIED', '公司已停用', 403);
    const accessRes = await request(a).get('/api/mist/workspaces/w1');
    expect(accessRes.status).toBe(403);
    expect(accessRes.body.error.message).toBe('公司已停用');

    nextErr = new MistApiError('CUSTOM_API_ERR', '接口参数错误', 400);
    const apiRes = await request(a).get('/api/mist/workspaces/w1');
    expect(apiRes.status).toBe(400);
    expect(apiRes.body.error.message).toBe('接口参数错误');

    // 鸭子类型伪造的 4xx 对象与普通 Error 挂属性都必须降级为 500 通用文案
    nextErr = Object.assign(new Error('INTERNAL_SQL_SECRET'), { code: 'FAKE_CLIENT', status: 400 });
    const fakeRes = await request(a).get('/api/mist/workspaces/w1');
    expect(fakeRes.status).toBe(500);
    expect(fakeRes.body.error.code).toBe('MIST_REQUEST_FAILED');
    expect(fakeRes.body.error.message).not.toContain('INTERNAL_SQL_SECRET');

    // MCP describe 同样只透出可信错误类
    const mcpFake = await request(a).post('/api/mist/mcp').send({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'bambook_query', arguments: { workspaceId: 'w1', type: 'order' } } });
    expect(JSON.stringify(mcpFake.body)).not.toContain('INTERNAL_SQL_SECRET');
    expect(JSON.stringify(mcpFake.body)).toContain('操作未完成，请稍后重试');

    nextErr = new MistCommandError('VALIDATION', '可信MCP校验', 422);
    const mcpTrusted = await request(a).post('/api/mist/mcp').send({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'bambook_query', arguments: { workspaceId: 'w1', type: 'order' } } });
    expect(JSON.stringify(mcpTrusted.body)).toContain('可信MCP校验');
  });

  it('explains unreachable addresses in plain Chinese without leaking raw ENOTFOUND or ECONNREFUSED codes', async () => {
    const server = app();
    const { body: { provider } } = await request(server).post('/api/mist/ai/platform-model/providers').set('x-test-user', 'platform').send(body);
    vi.stubGlobal('fetch', vi.fn(async () => { throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'ENOTFOUND' } }); }));
    const dnsRes = await request(server).post(`/api/mist/ai/platform-model/providers/${provider.id}/test`).set('x-test-user', 'platform').send({});
    expect(dnsRes.body).toEqual({ ok: false, error: '无法解析接口域名，请检查接口地址是否正确' });
    expect(dnsRes.body.error).not.toContain('ENOTFOUND');

    vi.stubGlobal('fetch', vi.fn(async () => { throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNREFUSED' } }); }));
    const refusedRes = await request(server).post(`/api/mist/ai/platform-model/providers/${provider.id}/test`).set('x-test-user', 'platform').send({});
    expect(refusedRes.body).toEqual({ ok: false, error: '接口服务器拒绝连接，请检查地址与端口是否正确' });
    expect(refusedRes.body.error).not.toContain('ECONNREFUSED');
  });

  it('reports a successful connection test with its latency', async () => {
    const server = app();
    const { body: { provider } } = await request(server).post('/api/mist/ai/platform-model/providers').set('x-test-user', 'platform').send(body);
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ choices: [{ message: { content: 'OK' } }] }), { status: 200 })));
    const res = await request(server).post(`/api/mist/ai/platform-model/providers/${provider.id}/test`).set('x-test-user', 'platform').send({});
    expect(res.body).toMatchObject({ ok: true });
    expect(typeof res.body.latencyMs).toBe('number');
  });

  it('returns validation errors as client errors', async () => {
    const res = await request(app()).post('/api/mist/ai/platform-model/providers').set('x-test-user', 'platform').send({ ...body, baseUrl: 'http://api.example.test' });
    expect(res.status).toBe(400);
    expect(res.body.error.message).toContain('https');
  });

  it('S1: rolls back disk state on audit failure across create/update/delete/order without leaking secrets', async () => {
    const server = app();
    const store = createPlatformProviderStore({ dir });

    // Create fails audit -> file rolled back (no provider persists)
    audit.mockRejectedValueOnce(new Error(`db audit down ${KEY}`));
    const createFail = await request(server).post('/api/mist/ai/platform-model/providers').set('x-test-user', 'platform').send(body);
    expect(createFail.status).toBe(500);
    expect(JSON.stringify(createFail.body)).not.toContain(KEY);
    expect(JSON.stringify(createFail.body)).not.toContain('db audit down');
    expect(store.list()).toEqual({ providers: [], order: [SUBSCRIPTION_SLOT] });

    // Create succeeds
    const p1Res = await request(server).post('/api/mist/ai/platform-model/providers').set('x-test-user', 'platform').send(body);
    const p2Res = await request(server).post('/api/mist/ai/platform-model/providers').set('x-test-user', 'platform').send({ ...body, name: 'Backup', apiKey: 'sk-backup-key-7777' });
    const id1 = p1Res.body.provider.id;
    const id2 = p2Res.body.provider.id;

    // Update fails audit -> original name/key/enabled preserved
    audit.mockRejectedValueOnce(new Error('audit update fail'));
    const updateFail = await request(server).patch(`/api/mist/ai/platform-model/providers/${id1}`).set('x-test-user', 'platform').send({ name: 'Renamed', apiKey: 'sk-rotated-secret-8888', enabled: false });
    expect(updateFail.status).toBe(500);
    expect(JSON.stringify(updateFail.body)).not.toContain('sk-rotated-secret-8888');
    expect(store.get(id1)).toMatchObject({ name: 'OpenAI', apiKey: KEY, enabled: true });

    // Reorder fails audit -> original order preserved
    audit.mockRejectedValueOnce(new Error('audit order fail'));
    const orderFail = await request(server).put('/api/mist/ai/platform-model/order').set('x-test-user', 'platform').send({ order: [id2, id1, SUBSCRIPTION_SLOT] });
    expect(orderFail.status).toBe(500);
    expect(store.list().order).toEqual([SUBSCRIPTION_SLOT, id1, id2]);

    // Delete fails audit -> provider still present
    audit.mockRejectedValueOnce(new Error('audit delete fail'));
    const deleteFail = await request(server).delete(`/api/mist/ai/platform-model/providers/${id1}`).set('x-test-user', 'platform');
    expect(deleteFail.status).toBe(500);
    expect(store.list().providers.map(p => p.id)).toEqual([id1, id2]);
  });

  it('S1: preserves original audit failure even if disk rollback throws', async () => {
    const store = createPlatformProviderStore({ dir });
    vi.spyOn(store, 'restore').mockImplementation(() => { throw new Error('disk rollback failed'); });
    const { MistApiError } = await import('./errors');
    const customAudit = vi.fn(async () => { throw new MistApiError('AUDIT_DOWN', '审计记录失败', 503); });
    const prisma = {
      userAccount: { findUnique: async () => ({ platformRole: 'platform_admin', status: 'active', deletedAt: null }) },
      auditLog: { create: customAudit },
    };
    const a = express();
    a.use(express.json());
    a.use('/api/mist', createMistRouter({
      prisma, repository: {} as any,
      subscriptions: new CodexSubscriptionService({ dir, enabled: false }),
      platformProviders: store,
      authenticate: (req, _res, next) => { (req as any).actor = { userId: 'platform', roles: ['owner'], permissions: ['*'] }; next(); },
    }));
    const res = await request(a).post('/api/mist/ai/platform-model/providers').set('x-test-user', 'platform').send(body);
    expect(res.status).toBe(503);
    expect(res.body.error.message).toBe('审计记录失败');
    expect(JSON.stringify(res.body)).not.toContain('disk rollback failed');
    expect(JSON.stringify(res.body)).not.toContain(KEY);
  });

  it('R2: skips rollback when another writer modifies disk during audit', async () => {
    const store = createPlatformProviderStore({ dir });
    const otherStore = createPlatformProviderStore({ dir });
    const { MistApiError } = await import('./errors');
    let concurrentId = '';
    const customAudit = vi.fn(async () => {
      concurrentId = otherStore.create({ ...body, name: 'ConcurrentWriter', apiKey: 'sk-concurrent-key-9999' }).id;
      throw new MistApiError('AUDIT_DOWN', '审计记录失败', 503);
    });
    const prisma = {
      userAccount: { findUnique: async () => ({ platformRole: 'platform_admin', status: 'active', deletedAt: null }) },
      auditLog: { create: customAudit },
    };
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const a = express();
      a.use(express.json());
      a.use('/api/mist', createMistRouter({
        prisma, repository: {} as any,
        subscriptions: new CodexSubscriptionService({ dir, enabled: false }),
        platformProviders: store,
        authenticate: (req, _res, next) => { (req as any).actor = { userId: 'platform', roles: ['owner'], permissions: ['*'] }; next(); },
      }));
      const res = await request(a).post('/api/mist/ai/platform-model/providers').set('x-test-user', 'platform').send(body);
      expect(res.status).toBe(503);
      expect(store.list().providers.some(p => p.id === concurrentId)).toBe(true);
    } finally {
      warnSpy.mockRestore();
    }
  });
});
