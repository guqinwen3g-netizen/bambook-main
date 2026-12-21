import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { createMistLocalRuntime } from './local';
import { createMistServer } from './server';
import { SERVICE_KEY_HEADER } from './agentIdentities';
import {
  buildDailyBriefFacts,
  computeDailyBriefScopeHash,
  generateAiDailyBrief,
  waitDailyBriefInFlightForTests,
} from './dailyBrief';
import { createMistState, type MistWorkspaceEnvelope } from '../shared/mistWorkspace';
import type { TokenPayload } from '../auth/service';

let directory: string;

beforeEach(async () => {
  directory = await mkdtemp(path.join(tmpdir(), 'daily-brief-'));
  vi.stubEnv('MIST_LOCAL_WORKSPACE', '1');
  vi.stubEnv('NODE_ENV', 'test');
});

afterEach(async () => {
  await waitDailyBriefInFlightForTests();
  vi.unstubAllEnvs();
  await rm(directory, { recursive: true, force: true });
});

describe('backend AI daily brief (per user × day × scopeHash)', () => {
  it('returns instant rule brief on first visit, upgrades silently via cached AI brief without changing revision, validates ref whitelist, enforces cooldown, and invalidates on scope change', async () => {
    const complete = vi.fn(async () => JSON.stringify({
      headline: '今天优先盯紧在途开发与待办，其余业务平稳推进。',
      items: [
        { ref: 'R1', strong: '优先跟进重点', text: '先核对第一条核心事项的进展与交期。', urgency: 'high' },
        { ref: 'R999', strong: '无目标补充项', text: '不存在的 ref 应被安全忽略。', urgency: 'info' },
      ],
      followUp: '今天最需要我先拍板的是哪一项？',
    }));

    const local = createMistLocalRuntime({ directory });
    const ceiling: { value: string[] | null } = { value: null };
    const origAuthorize = local.authorize;
    local.authorize = (db, prior, permission) =>
      origAuthorize(db, ceiling.value === null ? prior : { ...prior, permissionCeiling: ceiling.value }, permission);

    const app = createMistServer(undefined, { local, assistantDeps: { complete } });
    const human = request.agent(app);
    await human.get('/api/mist/session').expect(200);
    const wsBefore = (await human.get('/api/mist/workspaces/default').expect(200)).body.workspace;
    const base = `/api/mist/workspaces/${wsBefore.id}`;

    // 1. 首访立即返回确定性 rule 简报并后台触发一次异步 AI 升级
    const first = (await human.get(`${base}/daily-brief?locale=zh-CN`).expect(200)).body;
    expect(first.brief.source).toBe('rule');
    expect(first.brief.headline).toBeTruthy();
    expect(first.brief.items.length).toBeGreaterThan(0);
    expect(first.generating).toBe(true);

    await waitDailyBriefInFlightForTests();
    expect(complete).toHaveBeenCalledTimes(1);

    // 2. 再次访问直接命中当日 AI 缓存（0 额外模型调用），且业务 revision 未变、不产生任务通知
    const second = (await human.get(`${base}/daily-brief?locale=zh-CN`).expect(200)).body;
    expect(second.brief.source).toBe('ai');
    expect(second.brief.headline).toBe('今天优先盯紧在途开发与待办，其余业务平稳推进。');
    expect(second.brief.items).toHaveLength(2);
    expect(second.brief.items[0].target).toBeDefined();
    expect(second.brief.items[1].target).toBeUndefined(); // R999 幻觉链接已被白名单剔除
    expect(second.generating).toBe(false);
    expect(complete).toHaveBeenCalledTimes(1);

    const wsAfter = (await human.get(base).expect(200)).body.workspace;
    expect(wsAfter.revision).toBe(wsBefore.revision);
    expect((await human.get(`${base}/agent-task-notices`).expect(200)).body.items).toEqual([]);

    // 3. 15 分钟冷却内手动刷新不会重复调模型，且不报错
    const cooled = (await human.post(`${base}/daily-brief/refresh`).send({ locale: 'zh-CN' }).expect(200)).body;
    expect(cooled.brief.source).toBe('ai');
    expect(cooled.canRefresh).toBe(false);
    expect(cooled.brief.cooldownUntil).toBeTruthy();
    expect(complete).toHaveBeenCalledTimes(1);

    // 4. 权限范围缩小后 scopeHash 变化 -> 自动失效旧 AI 简报，不泄露高权限缓存
    ceiling.value = ['orders:read'];
    const restricted = (await human.get(`${base}/daily-brief?locale=zh-CN`).expect(200)).body;
    expect(restricted.brief.source).toBe('rule');
    expect(restricted.generating).toBe(false); // 缺少 ai:chat，不触发模型生成
    expect(restricted.brief.headline).not.toBe('今天优先盯紧在途开发与待办，其余业务平稳推进。');

    // 5. Agent 服务密钥不可直接访问个人简报
    ceiling.value = null;
    const identityId = randomUUID();
    await human.post(`${base}/agent-identities`).send({ id: identityId, name: '只读助理', ownerId: 'local-operator', mode: 'read' }).expect(201);
    const key = (await human.post(`${base}/agent-identities/${identityId}/issue`).send({ requestId: randomUUID(), version: 1 }).expect(200)).body.token;
    await request(app).get(`${base}/daily-brief`).set(SERVICE_KEY_HEADER, key).expect(403);
  });

  it('includes sorted roleIds in scopeHash, maps natural Chinese/English role labels, passes userName, and injects Xiaozhu identity', async () => {
    const baseActor = {
      userId: 'u-brief-1',
      companyId: 'c-1',
      displayName: '陈主管',
      roles: ['finance', 'owner'],
      roleIds: ['role-finance@c-1', 'role-super-admin@c-1'],
      permissions: ['ai:chat', 'orders:read'],
      departmentIds: ['d-1'],
      authorizationLoaded: true,
    } as unknown as TokenPayload;

    const hashA = computeDailyBriefScopeHash(baseActor, 'zh-CN');
    const hashOrderIndependent = computeDailyBriefScopeHash({
      ...baseActor,
      roleIds: ['role-super-admin@c-1', 'role-finance@c-1'],
    }, 'zh-CN');
    const hashChangedRoleId = computeDailyBriefScopeHash({
      ...baseActor,
      roleIds: ['role-sales-manager@c-1'],
    }, 'zh-CN');

    expect(hashA).toBe(hashOrderIndependent);
    expect(hashA).not.toBe(hashChangedRoleId);

    const state = createMistState({ id: () => 'db-id', now: '2026-12-22T00:00:00Z', actorName: '测试' }, 'empty');
    const workspace: MistWorkspaceEnvelope = { id: 'ws-1', ownerId: 'u-brief-1', name: '演示贸易有限公司', revision: 1, state };

    const zhFacts = buildDailyBriefFacts(workspace, baseActor, '2026-12-22', 'zh-CN');
    expect(zhFacts.userName).toBe('陈主管');
    expect(zhFacts.primaryRole).toBe('管理员');
    expect(zhFacts.roleNames).toEqual(['总经理', '财务']);
    expect(zhFacts.roleNames).not.toContain('owner');

    const enFacts = buildDailyBriefFacts(workspace, {
      ...baseActor,
      roles: ['sales_manager'],
      roleIds: ['role-sales-manager@c-1'],
    }, '2026-12-22', 'en-US');
    expect(enFacts.primaryRole).toBe('Department Manager');
    expect(enFacts.roleNames).toEqual(['Department Manager']);
    expect(enFacts.roleNames).not.toContain('sales_manager');

    const complete = vi.fn(async () => JSON.stringify({
      headline: '今天整体推进平稳。',
      items: [{ strong: '保持节奏', text: '随时让小竹查进度。', urgency: 'info' }],
      followUp: '今天想先看哪项？',
    }));
    await generateAiDailyBrief(zhFacts, { complete });
    const sent = complete.mock.calls[0][0];
    expect(sent.systemPrompt).toContain('小竹');
    expect(sent.systemPrompt).toContain('Xiaozhu');
    const payload = JSON.parse(sent.messages[0].content);
    expect(payload.userName).toBe('陈主管');
    expect(payload.primaryRole).toBe('管理员');
    expect(payload.roles).toEqual(['总经理', '财务']);
  });

  it('W2-C P1-4: collects 5 new role-critical fact categories and ranks facts by all 6 role weights', () => {
    const state = createMistState({ id: () => 'w2c-brief', now: '2026-12-22T00:00:00Z', actorName: '测试' }, 'empty');
    state.orders.push({
      id: 'ord-1', code: 'SO-26-001', type: 'garment', customerId: 'c-1', customer: '星辰贸易',
      season: 'AW26', lines: 1, qty: 100, amount: 12000, currency: 'USD', due: '2026-12-25',
      progress: 30, state: '生产中', tone: 'neutral', owner: '业务员A', ownerId: 'u-sales',
      governance: { status: 'pending', reviewerIds: ['u-mgr', 'u-admin'], requesterId: 'u-sales' },
    } as never);
    state.productions.push({
      id: 'prd-1', code: 'PRD-26-001', name: '精纺大衣', orderId: 'ord-1', order: 'SO-26-001',
      factory: '华东织厂', due: '2026-12-18', progress: 50, state: '生产中', closed: false,
    } as never);
    state.fulfillment.purchases.push({
      id: 'po-1', code: 'PO-26-001', orderId: 'ord-1', supplier: '华东织厂', description: '羊毛面料',
      quantity: 300, unit: '米', price: 45, currency: 'CNY', due: '2026-12-24', received: 0, state: 'pending',
    } as never);
    state.fulfillment.qcTasks.push({
      id: 'qc-1', code: 'QC-26-001', source: { kind: 'orderLine', orderId: 'ord-1', lineId: 'l1' },
      domain: 'garment', kind: 'final', factory: '华东织厂', location: '一车间', contact: '',
      due: '2026-12-22', requestedBy: '业务员A', assignee: 'QC质检', state: 'pending', reportIds: [], createdAt: '2026-12-20T00:00:00Z',
    } as never);
    state.fulfillment.shipments.push({
      id: 'shp-1', code: 'SHP-26-001', customerId: 'c-1', customer: '星辰贸易', domain: 'garment',
      consignee: 'Buyer', mode: 'sea', portOfLoading: 'Shanghai', portOfDischarge: 'Hamburg',
      incoterm: 'FOB', plannedDate: '2026-12-26', booking: '', lines: [{ lineId: 'l1', orderId: 'ord-1', quantity: 50, factoryConfirmedAt: '' }],
      note: '', fileIds: [], state: 'preparing', handoff: { at: '2026-12-21', by: '业务员A' }, accepted: undefined,
      requestedBy: '业务员A', requesterId: 'u-sales', createdAt: '2026-12-21T00:00:00Z',
    } as never);
    state.fulfillment.customs.push({
      id: 'cus-1', shipmentId: 'shp-1', code: 'CD-26-001', status: 'draft', declarationNo: '', hsCode: '62034200',
    } as never);
    state.invoices.push({
      id: 'inv-1', code: 'CI-26-001', orderId: 'ord-1', order: 'SO-26-001', customer: '星辰贸易',
      due: '2026-12-10', amount: 12000, open: 12000, currency: 'USD', financeStatus: 'confirmed',
    } as never);
    state.receipts.push({
      id: 'rc-1', code: 'BR-26-001', date: '2026-12-21', payer: '星辰贸易', amount: 5000,
      remaining: 5000, currency: 'USD', ref: 'TT-01', state: 'open',
    } as never);
    (state.exportRebate ??= { claims: [] } as never).claims.push({
      id: 'reb-1', code: 'RB-26-001', customsId: 'cus-1', customsCode: 'CD-26-001', state: 'filed',
      orderIds: ['ord-1'], hsCode: '62034200',
    } as never);
    state.platform.risks.push({
      id: 'rk-1', title: '客户信用预警', orderId: 'ord-1', state: 'Open', level: 'critical', basis: '', resolution: '',
    } as never);

    const workspace: MistWorkspaceEnvelope = { id: 'ws-w2c', ownerId: 'u-admin', name: '模拟贸易公司', revision: 3, state };
    const allPerms = [
      'ai:chat', 'orders:read', 'orders:write', 'orders:approve:order', 'procurement:read', 'procurement:approve',
      'production:read', 'qc:read', 'qc:inspect', 'shipments:read', 'logistics:handle', 'customs:read', 'customs:clear',
      'invoices:read', 'vouchers:read', 'vouchers:write', 'tax:read', 'risk:read', 'aftersales:read', 'quotations:read',
    ];
    const mkActor = (userId: string, role: string, roleId: string, perms = allPerms) => ({
      userId,
      companyId: 'c-w2c',
      displayName: role,
      roles: [role],
      roleIds: [roleId],
      permissions: perms,
      departmentIds: ['dept-1'],
      authorizationLoaded: true,
    }) as unknown as TokenPayload;

    const financeFacts = buildDailyBriefFacts(workspace, mkActor('u-fin', 'finance', 'role-finance'), '2026-12-22', 'zh-CN');
    expect(financeFacts.facts.map(f => f.category)).toEqual(expect.arrayContaining(['receivables_overdue', 'unmatched_receipts', 'export_rebates_pending']));
    expect(financeFacts.facts[0].category).toBe('receivables_overdue');
    expect(financeFacts.facts.slice(0, 3).map(f => f.category)).toContain('unmatched_receipts');

    const logisticsFacts = buildDailyBriefFacts(workspace, mkActor('u-log', 'logistics', 'role-logistics'), '2026-12-22', 'zh-CN');
    expect(logisticsFacts.facts.map(f => f.category)).toEqual(expect.arrayContaining(['shipments_pending_accept', 'customs_pending']));
    expect(logisticsFacts.facts[0].category).toBe('shipments_pending_accept');
    expect(logisticsFacts.facts[1].category).toBe('customs_pending');

    const qcFacts = buildDailyBriefFacts(workspace, mkActor('u-qc', 'qc', 'role-qc'), '2026-12-22', 'zh-CN');
    expect(qcFacts.facts[0].category).toBe('qc');

    const salesMgrFacts = buildDailyBriefFacts(workspace, mkActor('u-mgr', 'sales_manager', 'role-sales-manager'), '2026-12-22', 'zh-CN');
    expect(salesMgrFacts.facts.map(f => f.category)).toContain('purchase_approvals');
    expect(['approvals', 'purchase_approvals']).toContain(salesMgrFacts.facts[0].category);

    const salesPerms = allPerms.filter(p => !p.includes(':approve'));
    const salesFacts = buildDailyBriefFacts(workspace, mkActor('u-sales', 'sales', 'role-sales', salesPerms), '2026-12-22', 'zh-CN');
    expect(salesFacts.facts[0].category).toBe('production_overdue');

    const adminFacts = buildDailyBriefFacts(workspace, mkActor('u-admin', 'admin', 'role-admin'), '2026-12-22', 'zh-CN');
    expect(['approvals', 'purchase_approvals']).toContain(adminFacts.facts[0].category);
  });
});
