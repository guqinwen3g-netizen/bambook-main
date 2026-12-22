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
  computeDailyBriefFactsHash,
  computeDailyBriefScopeHash,
  DAILY_BRIEF_FAILURE_BACKOFF_MS,
  generateAiDailyBrief,
  resetDailyBriefProcessStateForTests,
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
  resetDailyBriefProcessStateForTests();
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

  it('W4-B P0-6: hashes businessAttributes/globalBusinessScope/isDepartmentHead/scope, invalidates stale cache via factsHash, enforces failure backoff, deduplicates pendingPayments & self-submitted approvals, keeps activeDevs/activeOrders without pre-truncation, and gates unmatched_receipts amount', async () => {
    // 1) computeDailyBriefScopeHash sensitivity to businessAttributes, globalBusinessScope, isDepartmentHead, and row-level scope
    const baseActor = {
      userId: 'u-scope-1',
      companyId: 'c-1',
      roles: ['sales_manager'],
      roleIds: ['role-sales-manager'],
      permissions: ['ai:chat', 'orders:read'],
      departmentIds: ['d-1'],
      businessAttributes: ['fabric_business'],
      globalBusinessScope: false,
      isDepartmentHead: false,
      authorizationLoaded: true,
    } as unknown as TokenPayload;
    const hBase = computeDailyBriefScopeHash(baseActor, 'zh-CN');
    expect(computeDailyBriefScopeHash({ ...baseActor, businessAttributes: ['garment_business'] }, 'zh-CN')).not.toBe(hBase);
    expect(computeDailyBriefScopeHash({ ...baseActor, globalBusinessScope: true }, 'zh-CN')).not.toBe(hBase);
    expect(computeDailyBriefScopeHash({ ...baseActor, isDepartmentHead: true }, 'zh-CN')).not.toBe(hBase);
    const scopeSelf = { actorId: 'u-scope-1', userIds: new Set(['u-scope-1']), teamIds: new Set(['d-1']), lines: new Set(['fabric']) } as any;
    const scopeTeam = { actorId: 'u-scope-1', userIds: new Set(['u-scope-1', 'u-scope-2']), teamIds: new Set(['d-1']), lines: new Set(['fabric']) } as any;
    expect(computeDailyBriefScopeHash(baseActor, 'zh-CN', scopeSelf)).not.toBe(computeDailyBriefScopeHash(baseActor, 'zh-CN', scopeTeam));

    // 2) Precision fixes in buildDailyBriefFacts
    const state = createMistState({ id: () => 'w4b-brief', now: '2026-12-22T00:00:00Z', actorName: '测试' }, 'empty');
    // Self-submitted pending payment request + pending order governance
    state.orders.push({
      id: 'ord-self', code: 'SO-26-SELF', type: 'garment', customerId: 'c-1', customer: '演示客户',
      season: 'AW26', lines: 1, qty: 100, amount: 5000, currency: 'USD', due: '2026-12-30',
      progress: 10, state: '生产中', tone: 'neutral', owner: '业务员', ownerId: 'u-sales',
      governance: { status: 'pending', reviewerIds: ['u-boss'], requesterId: 'u-sales' },
    } as never);
    state.payables.requests.push({
      id: 'pr-pending', code: 'PR-26-01', purpose: 'settlement', supplierId: 'sup-1', supplier: '演示织厂',
      currency: 'CNY', amount: 8000, state: 'pending', requesterId: 'u-sales', reviewerIds: ['u-boss'],
      submittedAt: '2026-12-21T00:00:00Z', paymentHistory: [],
    } as never);
    state.payables.requests.push({
      id: 'pr-approved', code: 'PR-26-02', purpose: 'settlement', supplierId: 'sup-1', supplier: '演示织厂',
      currency: 'CNY', amount: 6000, state: 'approved', requesterId: 'u-sales', reviewerIds: ['u-boss'],
      submittedAt: '2026-12-21T00:00:00Z', paymentHistory: [],
    } as never);
    state.receipts.push({
      id: 'rc-amt', code: 'BR-26-AMT', date: '2026-12-21', payer: '演示客户', amount: 9876,
      remaining: 9876, currency: 'USD', ref: 'TT-99', state: 'open',
    } as never);
    state.devs.push({
      id: 'dev-1', code: 'DEV-26-01', name: '精纺样品', customer: '演示客户', stage: 1,
    } as never);
    // Add 3 overdue productions to confirm activeDevs / activeOrders are still collected (not dropped by < 2 / < 3)
    for (let i = 1; i <= 3; i++) {
      state.productions.push({
        id: `prd-${i}`, code: `PRD-${i}`, name: `大衣${i}`, orderId: 'ord-self', order: 'SO-26-SELF',
        factory: '演示厂', due: '2026-12-10', progress: 20, state: '生产中', closed: false,
      } as never);
    }
    const ws: MistWorkspaceEnvelope = { id: 'ws-w4b', ownerId: 'u-boss', name: '演示贸易公司', revision: 1, state };

    // (a) Self-submitted requester without approval permission: approvals urgency is NOT high, and pendingPayments only counts approved unpaid (1, not pending 2)
    const salesActor = {
      userId: 'u-sales',
      companyId: 'c-1',
      displayName: '业务员',
      roles: ['sales'],
      roleIds: ['role-sales'],
      permissions: ['ai:chat', 'orders:read', 'products:read', 'production:read', 'invoices:read', 'quotations:read'],
      departmentIds: ['d-1'],
      authorizationLoaded: true,
    } as unknown as TokenPayload;
    const salesFacts = buildDailyBriefFacts(ws, salesActor, '2026-12-22', 'zh-CN');
    expect(salesFacts.counts.pendingPayments).toBe(1);
    const salesApproval = salesFacts.facts.find(f => f.category === 'approvals');
    expect(salesApproval?.urgency).toBe('normal');
    // activeDevs/activeOrders remain collectible even when >=3 other facts already exist
    expect(salesFacts.facts.map(f => f.category)).toContain('development');
    // unmatched_receipts hides amount when caller lacks vouchers:read / invoices:reconcile / finance:read
    const salesUnmatched = salesFacts.facts.find(f => f.category === 'unmatched_receipts');
    expect(salesUnmatched).toBeDefined();
    expect(salesUnmatched!.detail).not.toContain('9,876');
    expect(salesUnmatched!.detail).not.toContain('9876');

    // (b) Approver with finance/voucher scope gets high urgency on approvals and sees unmatched_receipts amount
    const bossActor = {
      userId: 'u-boss',
      companyId: 'c-1',
      displayName: '总经理',
      roles: ['owner'],
      roleIds: ['role-super-admin'],
      permissions: ['ai:chat', 'orders:read', 'orders:approve:change_price', 'vouchers:read', 'invoices:read'],
      departmentIds: ['d-1'],
      authorizationLoaded: true,
    } as unknown as TokenPayload;
    const bossFacts = buildDailyBriefFacts(ws, bossActor, '2026-12-22', 'zh-CN');
    expect(bossFacts.facts.find(f => f.category === 'approvals')?.urgency).toBe('high');
    expect(bossFacts.facts.find(f => f.category === 'unmatched_receipts')?.detail).toContain('9876 USD');
    expect(computeDailyBriefFactsHash(salesFacts)).not.toBe(computeDailyBriefFactsHash(bossFacts));

    // 3) Live factsHash invalidation + failure backoff end-to-end via HTTP
    let llmCall = 0;
    const complete = vi.fn(async () => {
      llmCall += 1;
      if (llmCall === 1) {
        return JSON.stringify({
          headline: '第一版 AI 简报',
          items: [{ strong: '首版摘要', text: '基于初始事实生成。', urgency: 'info' }],
          followUp: '还有什么需要核对？',
        });
      }
      if (llmCall === 2) {
        throw new Error('simulated upstream timeout');
      }
      return JSON.stringify({
        headline: '第二版 AI 简报',
        items: [{ strong: '最新摘要', text: '基于最新业务事实生成。', urgency: 'info' }],
        followUp: '需要继续跟进吗？',
      });
    });

    const local = createMistLocalRuntime({ directory });
    const app = createMistServer(undefined, { local, assistantDeps: { complete } });
    const client = request.agent(app);
    await client.get('/api/mist/session').expect(200);
    const createdWs = (await client.get('/api/mist/workspaces/default').expect(200)).body.workspace;
    const base = `/api/mist/workspaces/${createdWs.id}`;

    // Warm up initial AI brief
    await client.get(`${base}/daily-brief?locale=zh-CN`).expect(200);
    await waitDailyBriefInFlightForTests();
    const cachedHit = (await client.get(`${base}/daily-brief?locale=zh-CN`).expect(200)).body;
    expect(cachedHit.brief.source).toBe('ai');
    expect(cachedHit.brief.headline).toBe('第一版 AI 简报');
    expect(complete).toHaveBeenCalledTimes(1);

    // Mutate workspace business facts (create a new urgent task or order) -> factsHash changes!
    await client.post(`${base}/commands`).send({
      requestId: randomUUID(),
      expectedRevision: createdWs.revision,
      command: { type: 'task.save', payload: { title: '新增紧急待办核对', due: '2026-10-01', note: '触发简报鲜活度失效' } },
    }).expect(200);

    // Next GET detects factsHash mismatch -> immediately returns fresh rule brief & schedules 1 background AI refresh (which fails in call #2)
    const stale = (await client.get(`${base}/daily-brief?locale=zh-CN`).expect(200)).body;
    expect(stale.brief.source).toBe('rule');
    expect(stale.brief.headline).not.toBe('第一版 AI 简报');
    expect(stale.generating).toBe(true);
    await waitDailyBriefInFlightForTests();
    expect(complete).toHaveBeenCalledTimes(2);

    // Because call #2 failed, 60s failure backoff prevents hammering the LLM on immediate retry GET
    const backedOff = (await client.get(`${base}/daily-brief?locale=zh-CN`).expect(200)).body;
    expect(backedOff.brief.source).toBe('rule');
    expect(backedOff.generating).toBe(false);
    expect(complete).toHaveBeenCalledTimes(2);
    expect(DAILY_BRIEF_FAILURE_BACKOFF_MS).toBe(60_000);
  });
});

describe('Wave 6 P1-2, P1-3 & P1-4: 简报提议/治理审批/示例过滤、单租户并发拆分、写库前漂移守卫、forceRefresh 补刷与 Locale 回退', () => {
  it('P1-3: 补扫订单变更/取消/结案/超装待审批，过滤示例邮件与终态订单，并保留本人可见未过期 pending agentProposals', async () => {
    const actor: TokenPayload = {
      userId: 'u-mgr',
      displayName: '主管',
      roles: ['owner'],
      roleIds: ['role-sales-manager'],
      permissions: ['orders:read', 'orders:approve:change_delivery', 'emails:read', 'ai:chat'],
      departmentIds: ['dept-1'],
      isDepartmentHead: true,
      authorizationLoaded: true,
    };
    const state = createMistState({ id: (() => { let n = 0; return () => `db-w6-${++n}`; })(), now: '2026-10-15T02:00:00.000Z', actorName: '主管' }, 'empty');
    state.orders.push(
      {
        id: 'ord-chg', code: 'SO-CHG-1', type: 'garment', customerId: 'c1', customer: '客户甲', season: 'AW26', lines: 1, qty: 100, amount: 1000, currency: 'USD', due: '2026-11-01', progress: 0, state: '生产中', tone: 'neutral', owner: '业务员', ownerId: 'u-sales', img: 'coat', checklist: [], handoffAt: null, createdAt: '2026-10-01T00:00:00Z', updatedAt: '2026-10-01T00:00:00Z',
        governance: {
          status: 'approved',
          contract: {} as any,
          rounds: [{ id: 'rd-chg', kind: 'change', status: 'pending', requesterId: 'u-sales', reviewerIds: ['u-mgr'], submittedAt: '2026-10-14T00:00:00Z', snapshot: {} as any, reason: '改期' }],
          effectiveVersion: 1,
          changeDraft: { contract: {} as any, orderPatch: { season: 'AW26', currency: 'USD', due: '2026-11-10' }, lines: [], reason: '改期', status: 'pending' },
        },
      } as any,
      {
        id: 'ord-can', code: 'SO-CAN-1', type: 'garment', customerId: 'c1', customer: '客户甲', season: 'AW26', lines: 1, qty: 50, amount: 500, currency: 'USD', due: '2026-11-01', progress: 0, state: '取消审批中', tone: 'warn', owner: '业务员', ownerId: 'u-sales', img: 'coat', checklist: [], handoffAt: null, createdAt: '2026-10-01T00:00:00Z', updatedAt: '2026-10-01T00:00:00Z',
        governance: {
          status: 'approved',
          contract: {} as any,
          rounds: [],
          effectiveVersion: 1,
          cancellation: { id: 'can-1', status: 'pending', reason: '客户取消', requesterId: 'u-sales', requesterName: '业务员', requestedAt: '2026-10-14T00:00:00Z', reviewerIds: ['u-mgr'] },
        },
      } as any,
      {
        id: 'ord-voided', code: 'SO-VOID-1', type: 'garment', customerId: 'c1', customer: '客户甲', season: 'AW26', lines: 1, qty: 10, amount: 100, currency: 'USD', due: '2026-11-01', progress: 0, state: '生产中', tone: 'neutral', owner: '业务员', ownerId: 'u-sales', img: 'coat', checklist: [], handoffAt: null, createdAt: '2026-10-01T00:00:00Z', updatedAt: '2026-10-01T00:00:00Z',
        governance: { status: 'void', contract: {} as any, rounds: [], effectiveVersion: 0 },
      } as any,
    );
    state.orderLines.push({
      id: 'ln-1', orderId: 'ord-chg', name: '外套', style: 'ST-1', img: 'coat', qty: 100, unit: '件', price: 10, made: 0, qc: 0,
      closure: { id: 'cl-1', status: 'pending', requesterId: 'u-sales', reviewerIds: ['u-mgr'] },
      overShips: [{ id: 'os-1', status: 'pending', requesterId: 'u-sales', reviewerIds: ['u-mgr'] }],
    } as any);
    state.email.messages.push(
      { id: 'm-ex', accountId: 'a1', folder: 'inbox', read: false, example: true, subject: '示例邮件不应计入' } as any,
      { id: 'm-real', accountId: 'a1', folder: 'inbox', read: false, example: false, subject: '真实未读业务邮件' } as any,
    );
    state.agentProposals = [
      { id: 'p-live', ownerId: 'u-mgr', owner: '主管', state: 'pending', summary: ['待确认新建草稿'], createdAt: '2026-10-15T00:00:00Z', command: { type: 'order.create', payload: {} } } as any,
    ];

    const envelope = { id: 'ws-w6', name: '测试公司', revision: 1, ownerId: 'u-mgr', state, access: { role: 'owner', canManageMembers: true, canManageCompany: true, hidden: [] } } as unknown as MistWorkspaceEnvelope;
    const facts = buildDailyBriefFacts(envelope, actor, '2026-10-15', 'zh-CN');
    // 变更 + 取消 + 条目结案 + 超装 = 4 项审批，且终态 ord-voided 不计入 activeOrders
    expect(facts.counts.pendingApprovals).toBe(4);
    expect(facts.counts.activeOrders).toBe(2);
    expect(facts.counts.unreadEmails).toBe(1);
    expect(facts.counts.pendingProposals).toBe(1);
    expect(facts.facts.some(f => f.category === 'approvals' && f.urgency === 'high')).toBe(true);
    expect(facts.facts.some(f => f.category === 'proposals')).toBe(true);
  });

  it('P1-4: 并发上限拆分为单租户 2 + 全局 12，且 forceRefresh 命中运行中任务后自动接力补刷一次', async () => {
    const {
      DAILY_BRIEF_MAX_GLOBAL_IN_FLIGHT,
      DAILY_BRIEF_MAX_TENANT_IN_FLIGHT,
      scheduleDailyBriefGeneration,
    } = await import('./dailyBrief');
    expect(DAILY_BRIEF_MAX_GLOBAL_IN_FLIGHT).toBe(12);
    expect(DAILY_BRIEF_MAX_TENANT_IN_FLIGHT).toBe(2);

    const gates: Array<() => void> = [];
    const makeJob = () => () => new Promise<void>(resolve => { gates.push(resolve); });

    // 单租户 tA 最多占 2 个并发槽，第 3 个被拒绝，但租户 tB 仍可正常调度
    expect(scheduleDailyBriefGeneration('tA:u1:d:zh:s', makeJob(), { tenantKey: 'tA' })).toBe(true);
    expect(scheduleDailyBriefGeneration('tA:u2:d:zh:s', makeJob(), { tenantKey: 'tA' })).toBe(true);
    expect(scheduleDailyBriefGeneration('tA:u3:d:zh:s', makeJob(), { tenantKey: 'tA' })).toBe(false);
    expect(scheduleDailyBriefGeneration('tB:u1:d:zh:s', makeJob(), { tenantKey: 'tB' })).toBe(true);

    // 同一 key 命中运行中任务时，enqueueIfRunning=true 会接力补刷一次
    let followUpRan = 0;
    expect(scheduleDailyBriefGeneration('tB:u1:d:zh:s', async () => { followUpRan++; }, { tenantKey: 'tB', enqueueIfRunning: true })).toBe(true);

    for (let i = 0; i < 10 && gates.length < 3; i++) await Promise.resolve();
    expect(gates.length).toBe(3);
    while (gates.length) gates.shift()!();
    await waitDailyBriefInFlightForTests();
    expect(followUpRan).toBe(1);
  });

  it('P1-2, P1-3 & P1-4: 路由支持 X-Bambook-Locale 回退、固定经营时钟、数据变化不误拦冷却、且写库前权限漂移静默丢弃不写库', async () => {
    let releaseLlm!: (value: string) => void;
    let callCount = 0;
    const complete = vi.fn(async () => {
      callCount++;
      if (callCount === 2) {
        return new Promise<string>(resolve => { releaseLlm = resolve; });
      }
      return JSON.stringify({
        headline: callCount === 1 ? 'English brief headline for today.' : 'Refreshed headline after restore.',
        items: [{ ref: 'R1', strong: 'Top priority', text: 'Check active item.', urgency: 'high' }],
        followUp: 'What next?',
      });
    });

    const local = createMistLocalRuntime({ directory });
    const allowAi = { value: true };
    const origAuthorize = local.authorize;
    local.authorize = (db, prior, permission) =>
      origAuthorize(
        db,
        allowAi.value ? prior : { ...prior, permissionCeiling: ['orders:read'] },
        permission,
      );

    const app = createMistServer(undefined, { local, assistantDeps: { complete } });
    const human = request.agent(app);
    await human.get('/api/mist/session').expect(200);
    const ws = (await human.get('/api/mist/workspaces/default').expect(200)).body.workspace;
    const base = `/api/mist/workspaces/${ws.id}`;

    // 设置固定经营时钟 2026-10-15 并插入一条本人 pending agentProposal（使用空底板避免默认演示风险把 normal 提议挤出前 5 项）
    const rawRow = await local.database.mistWorkspace.findUnique({ where: { id: ws.id } });
    const cleanState = createMistState({ id: randomUUID, now: '2026-10-15T04:00:00.000Z', actorName: '本地操作员' }, 'empty');
    cleanState.settings = { ...cleanState.settings, businessClock: { mode: 'fixed', at: '2026-10-15T04:00:00.000Z', timezone: 'Asia/Shanghai' } };
    cleanState.agentProposals = [{
      id: 'prop-w6-1', ownerId: 'local-operator', owner: '本地操作员', state: 'pending',
      createdAt: '2026-10-15T03:00:00.000Z', summary: ['拟建采购草稿'],
      command: { type: 'order.create', payload: {} },
    } as any];
    rawRow.state = cleanState;
    await local.database.mistWorkspace.update({ where: { id: ws.id }, data: { state: rawRow.state } });

    // 1) 通过 X-Bambook-Locale header 回退英文，且 date 对齐固定经营时钟 2026-10-15
    const first = (await human.get(`${base}/daily-brief`).set('X-Bambook-Locale', 'en-US').expect(200)).body;
    expect(first.brief.locale).toBe('en-US');
    expect(first.brief.date).toBe('2026-10-15');
    expect(first.brief.items.some((i: any) => /AI draft/i.test(i.strong))).toBe(true);
    await waitDailyBriefInFlightForTests();
    const cachedEn = (await human.get(`${base}/daily-brief`).set('X-Bambook-Locale', 'en-US').expect(200)).body;
    expect(cachedEn.brief.source).toBe('ai');
    expect(cachedEn.brief.date).toBe('2026-10-15');

    // 2) 数据变化（新增紧急风险）后，即使在 15 分钟冷却期内，POST /daily-brief/refresh 也不应被旧冷却误拦
    const rowAfterCache = await local.database.mistWorkspace.findUnique({ where: { id: ws.id } });
    rowAfterCache.state.platform.risks.push({
      id: 'risk-w6-new', code: 'RSK-W6', title: '新发紧急风险', basis: '交期预警', level: 'critical', state: 'Open', createdAt: '2026-10-15T04:00:00.000Z',
    });
    await local.database.mistWorkspace.update({ where: { id: ws.id }, data: { state: rowAfterCache.state } });
    const refreshed = (await human.post(`${base}/daily-brief/refresh`).set('X-Bambook-Locale', 'en-US').send({}).expect(200)).body;
    expect(refreshed.generating).toBe(true);
    expect(complete).toHaveBeenCalledTimes(2);

    // 3) 异步 LLM 返回前撤销 ai:chat 权限 -> 写库前复查发现漂移，静默丢弃不写库！
    allowAi.value = false;
    releaseLlm(JSON.stringify({
      headline: 'STALE_SHOULD_NOT_BE_WRITTEN',
      items: [{ ref: 'R1', strong: 'Stale', text: 'Should be discarded.', urgency: 'high' }],
    }));
    await waitDailyBriefInFlightForTests();

    // 恢复权限读取缓存，确认 STALE_SHOULD_NOT_BE_WRITTEN 从未写入
    allowAi.value = true;
    const afterRestore = (await human.get(`${base}/daily-brief`).set('X-Bambook-Locale', 'en-US').expect(200)).body;
    expect(afterRestore.brief.headline).not.toBe('STALE_SHOULD_NOT_BE_WRITTEN');
  });
});
