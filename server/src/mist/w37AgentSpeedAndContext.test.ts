import express from 'express';
import request from 'supertest';
import * as XLSX from 'xlsx';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { TokenPayload } from '../auth/service';
import type { LlmCompletionInput } from '../ai/llmProviders';
import { applyMistCommand, createMistState, mistCommandPermission } from '../shared/mistWorkspace';
import { MemoryMistDatabase, testAuthority } from './__tests__/support';
import { MistPrivateFiles } from './files';
import { MistRepository } from './repository';
import { createMistRouter } from './route';
import { runMistAssistant, type MistAssistantDependencies } from './assistant';
import { invokePlatformTaskTool, MistPlatformTaskWorker } from './platformTaskWorker';
import { agentGet } from './agentRead';
import { createMistLocalRuntime } from './local';
import { createMistServer } from './server';
import { taskRecord } from './agentTasks';
import { MistApiError } from './errors';
import type { AgentActor } from './agentDelegation';

function makePdf(text: string, pageCount = 1) {
  const font = 3 + 2 * pageCount;
  const objects = [
    '<</Type/Catalog/Pages 2 0 R>>',
    `<</Type/Pages/Kids[${Array.from({ length: pageCount }, (_, i) => `${3 + 2 * i} 0 R`).join(' ')}]/Count ${pageCount}>>`,
  ];
  for (let page = 1; page <= pageCount; page++) {
    const stream = `BT /F1 12 Tf 10 50 Td (${page === pageCount ? text : `Page ${page}: filler`}) Tj ET`;
    objects.push(
      `<</Type/Page/Parent 2 0 R/MediaBox[0 0 300 100]/Contents ${2 + 2 * page} 0 R/Resources<</Font<</F1 ${font} 0 R>>>>>>`,
      `<</Length ${stream.length}>>\nstream\n${stream}\nendstream`,
    );
  }
  objects.push('<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>');
  let out = '%PDF-1.4\n';
  const offsets: number[] = [];
  objects.forEach((obj, idx) => {
    offsets.push(out.length);
    out += `${idx + 1} 0 obj\n${obj}\nendobj\n`;
  });
  const xref = out.length;
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map(o => String(o).padStart(10, '0') + ' 00000 n \n').join('')}trailer\n<</Size ${objects.length + 1}/Root 1 0 R>>\nstartxref\n${xref}\n%%EOF`;
  return Buffer.from(out);
}

function makeWorkbook(rows: string[][]) {
  const book = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet(rows), 'Sheet1');
  return XLSX.write(book, { type: 'buffer', bookType: 'xlsx' }) as Buffer;
}

describe('Wave 37 Track 2: Backend speed, lean AI projection, parallel attachments & record context', () => {
  const companyId = '11111111-1111-4111-8111-111111111111';
  const foreignCompanyId = '22222222-2222-4222-8222-222222222222';
  const makeCredential = (w: string, id: string, gen: string) => `bma1_${w}_${id}_${gen.replace(/-/g, '').padEnd(43, 'a').slice(0, 43)}`;

  let root: string;
  let db: MemoryMistDatabase;
  let auth: ReturnType<typeof testAuthority>;
  let repo: MistRepository;
  let workspaceId: string;
  let foreignWorkspaceId: string;
  let actor: TokenPayload;
  const workers: MistPlatformTaskWorker[] = [];

  beforeEach(async () => {
    root = await mkdtemp(path.join(tmpdir(), 'w37-speed-ctx-'));
    db = new MemoryMistDatabase();
    auth = testAuthority();
    actor = {
      userId: 'w37-sales',
      displayName: '跟单员小王',
      roles: ['sales'],
      permissions: ['ai:chat', 'orders:read', 'products:read', 'products:write', 'invoices:read', 'procurement:read', 'relations:read'],
      departmentIds: [],
      companyId,
      authorizationLoaded: true,
    } as unknown as TokenPayload;
    auth.users.set(actor.userId, { active: true, permissions: [...(actor.permissions ?? [])] });
    db.companyMembers.push({ companyId, userId: actor.userId, status: 'active' });

    let seq = 0;
    const state = createMistState({ id: () => `row-${++seq}`, now: '2026-12-10T08:00:00Z', actorName: '跟单员小王' } as any, 'demo');
    state.orders[0].ownerId = actor.userId;
    if (state.orders[1]) {
      state.orders[1].ownerId = 'other-sales';
      const otherCustomer = state.customers.find(c => c.ownerId !== actor.userId);
      if (otherCustomer) state.orders[1].customerId = otherCustomer.id;
    }

    workspaceId = randomUUID();
    foreignWorkspaceId = randomUUID();
    const row = {
      id: workspaceId,
      ownerId: 'boss',
      companyId,
      slug: `company@${companyId}`,
      name: 'W37 模拟公司',
      revision: 3,
      state,
      createdAt: new Date(),
      updatedAt: new Date(),
    };
    db.workspaces.set(workspaceId, row);
    db.workspaces.set(foreignWorkspaceId, {
      ...row,
      id: foreignWorkspaceId,
      companyId: foreignCompanyId,
      slug: `company@${foreignCompanyId}`,
      state: structuredClone(state),
    });

    repo = new MistRepository(
      db,
      { createMistState, applyMistCommand, mistCommandPermission },
      new MistPrivateFiles(root),
      auth.authorize,
    );
    repo.setPlatformTaskRuntime(() => true);
  });

  afterEach(async () => {
    await Promise.all(workers.splice(0).map(w => w.stop()));
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    await rm(root, { recursive: true, force: true });
  });

  function spyWorkspaceFindFirst() {
    const queries: Array<any> = [];
    const origTx = db.$transaction.bind(db);
    const spy = vi.spyOn(db, '$transaction').mockImplementation(async (run: (tx: any) => Promise<any>) => {
      return origTx(async (tx: any) => {
        const origFindFirst = tx.mistWorkspace.findFirst;
        tx.mistWorkspace.findFirst = async (query: any) => {
          queries.push(query);
          return origFindFirst(query);
        };
        return run(tx);
      });
    });
    return { queries, restore: () => spy.mockRestore(), clear: () => { queries.length = 0; } };
  }

  describe('1. GET /workspaces/:id/assistant/status lightweight taskAccess authorization', () => {
    function buildStatusApp(currentActor: TokenPayload | null) {
      const app = express();
      app.use(express.json());
      const router = createMistRouter({
        repository: repo,
        authenticate: ((req: any, res: any, next: any) => {
          if (!currentActor) {
            res.status(401).json({ error: { code: 'UNAUTHORIZED', message: '请先登录' } });
            return;
          }
          req.actor = currentActor;
          next();
        }) as any,
        assistantDeps: {
          providers: () => [{ id: 'mock', label: 'Mock', model: 'mock-fast', apiKey: 'k', baseUrl: 'http://127.0.0.1:1' }] as any,
          subscription: () => null,
        },
      });
      app.use('/api/mist', router);
      return app;
    }

    it('authorizes via lightweight metadata taskAccess without loading full JSONB state or calling preparedView/getForAssistant', async () => {
      const tracker = spyWorkspaceFindFirst();
      const getForAssistantSpy = vi.spyOn(repo, 'getForAssistant');
      const preparedViewSpy = vi.spyOn(repo as any, 'preparedView');

      const app = buildStatusApp(actor);
      const res = await request(app).get(`/api/mist/workspaces/${workspaceId}/assistant/status`).expect(200);

      expect(res.body).toEqual({ configured: true, models: ['mock-fast'], mode: 'read_only' });
      expect(getForAssistantSpy).not.toHaveBeenCalled();
      expect(preparedViewSpy).not.toHaveBeenCalled();
      expect(tracker.queries).toHaveLength(1);
      // 必须携带轻量 metadata select，严禁拉取整库 JSONB state
      expect(tracker.queries[0]).toMatchObject({
        where: { id: workspaceId },
        select: { id: true, companyId: true, ownerId: true },
      });
      tracker.restore();
    });

    it('enforces auth, ai:chat permission, disabled account, cross-tenant workspace, and invalid UUID rejections identically', async () => {
      // 未登录 -> 401
      await request(buildStatusApp(null)).get(`/api/mist/workspaces/${workspaceId}/assistant/status`).expect(401);

      // 无效 UUID -> 400
      await request(buildStatusApp(actor)).get('/api/mist/workspaces/not-a-uuid/assistant/status').expect(400);

      // 跨公司工作区 -> 404
      await request(buildStatusApp(actor)).get(`/api/mist/workspaces/${foreignWorkspaceId}/assistant/status`).expect(404);

      // 撤销 ai:chat -> 403
      auth.users.set(actor.userId, { active: true, permissions: ['orders:read'] });
      await request(buildStatusApp(actor)).get(`/api/mist/workspaces/${workspaceId}/assistant/status`).expect(403);

      // 停用账号 -> 401
      auth.users.set(actor.userId, { active: false, permissions: ['ai:chat'] });
      await request(buildStatusApp(actor)).get(`/api/mist/workspaces/${workspaceId}/assistant/status`).expect(401);
    });
  });

  describe('2. assignPersonalAgentTask transaction deduplication & lightweight ensurePersonalAgent', () => {
    it('compresses assignPersonalAgentTask with intentRefs from 2-3 full-state reads down to strictly 1 full-state read', async () => {
      const visible = await repo.get(actor, workspaceId);
      const orderId = visible.state.orders[0].id;

      // 先开通一次个人身份，模拟绝大多数后续发消息的稳态场景
      const firstIdentity = await repo.ensurePersonalAgent(actor, workspaceId, makeCredential);
      expect(firstIdentity.kind).toBe('personal');

      // 单独调用 ensurePersonalAgent 对已存在的公司成员身份走轻量 taskAccess，0 次整库 JSONB 读取，0 写入
      const receiptSizeBefore = db.receipts.size;
      const tracker = spyWorkspaceFindFirst();
      const againIdentity = await repo.ensurePersonalAgent(actor, workspaceId, makeCredential);
      expect(againIdentity.id).toBe(firstIdentity.id);
      expect(db.receipts.size).toBe(receiptSizeBefore);
      expect(tracker.queries.filter(q => !q?.select)).toHaveLength(0);
      tracker.clear();

      // 带 intentRefs 发送个人 Agent 任务：全流程整库 JSONB 读取（无 select 的 findFirst）严格为 1 次！
      const created = await repo.assignPersonalAgentTask(
        actor,
        workspaceId,
        {
          requestId: randomUUID(),
          name: '核对订单',
          instructions: '核对交期',
          intentRefs: [{ kind: 'orders', id: orderId }],
        },
        makeCredential,
      );
      expect(created.intentRefs).toEqual([{ kind: 'orders', id: orderId }]);
      const fullStateReads = tracker.queries.filter(query => !query?.select);
      expect(fullStateReads).toHaveLength(1);
      tracker.restore();
    });

    it('preserves exact error codes, zero dirty writes on invalid/inaccessible intentRefs, disabled personal agent, runtime outage, and idempotent retries', async () => {
      const visible = await repo.get(actor, workspaceId);
      const visibleOrderId = visible.state.orders[0].id;
      const hiddenOrderId = db.workspaces.get(workspaceId)!.state.orders.find((o: any) => !visible.state.orders.some(v => v.id === o.id))?.id;
      expect(hiddenOrderId).toBeTruthy();

      const receiptsBefore = db.receipts.size;
      // 1) 无效格式 -> 400，且 0 写入（不创建个人身份）
      await expect(repo.assignPersonalAgentTask(actor, workspaceId, {
        requestId: randomUUID(),
        name: '坏引用',
        instructions: '核对',
        intentRefs: [{ kind: 'orders', id: visibleOrderId, extra: true }],
      }, makeCredential)).rejects.toMatchObject({ status: 400 });

      // 2) 越权/他人名下订单 -> 404，且 0 写入（不创建个人身份）
      await expect(repo.assignPersonalAgentTask(actor, workspaceId, {
        requestId: randomUUID(),
        name: '越权引用',
        instructions: '核对',
        intentRefs: [{ kind: 'orders', id: hiddenOrderId }],
      }, makeCredential)).rejects.toMatchObject({ status: 404 });
      expect(db.receipts.size).toBe(receiptsBefore);

      // 3) 跨公司 -> 404
      await expect(repo.assignPersonalAgentTask(actor, foreignWorkspaceId, {
        requestId: randomUUID(),
        name: '跨公司',
        instructions: '核对',
      }, makeCredential)).rejects.toMatchObject({ status: 404 });

      // 4) 平台执行器不可用 -> 503 PRECONDITION，且不产生任务脏写
      repo.setPlatformTaskRuntime(() => false);
      await expect(repo.assignPersonalAgentTask(actor, workspaceId, {
        requestId: randomUUID(),
        name: '模型离线',
        instructions: '核对',
      }, makeCredential)).rejects.toMatchObject({ code: 'PRECONDITION', status: 503 });
      expect(db.receipts.size).toBe(receiptsBefore);

      // 5) 恢复可用后正常创建，并验证同一 requestId 并发/幂等重试返回同一任务
      repo.setPlatformTaskRuntime(() => true);
      const reqId = randomUUID();
      const first = await repo.assignPersonalAgentTask(actor, workspaceId, {
        requestId: reqId,
        name: '幂等任务',
        instructions: '核对状态',
        intentRefs: [{ kind: 'orders', id: visibleOrderId }],
      }, makeCredential);
      const replay = await repo.assignPersonalAgentTask(actor, workspaceId, {
        requestId: reqId,
        name: '幂等任务',
        instructions: '核对状态',
        intentRefs: [{ kind: 'orders', id: visibleOrderId }],
      }, makeCredential);
      expect(replay.id).toBe(first.id);

      // 6) 管理员停用个人 Agent 后 -> 403（即使平台离线也先报停用或严格 403）
      const adminActor = {
        userId: 'company-admin',
        displayName: '管理员',
        roles: ['admin'],
        permissions: ['ai:chat', 'users:write'],
        departmentIds: [],
        companyId,
        authorizationLoaded: true,
      } as unknown as TokenPayload;
      auth.users.set(adminActor.userId, { active: true, permissions: ['ai:chat', 'users:write'] });
      db.companyMembers.push({ companyId, userId: adminActor.userId, status: 'active' });
      const personal = await repo.ensurePersonalAgent(actor, workspaceId, makeCredential);
      await repo.configureAgentIdentity(adminActor, workspaceId, personal.id, {
        requestId: randomUUID(),
        version: personal.version,
        name: personal.name,
        ownerId: personal.ownerId,
        mode: personal.mode,
        enabled: false,
      });
      await expect(repo.assignPersonalAgentTask(actor, workspaceId, {
        requestId: randomUUID(),
        name: '已停用测试',
        instructions: '核对',
      }, makeCredential)).rejects.toMatchObject({ status: 403, message: expect.stringContaining('已被管理员停用') });
    });
  });

  describe('3. Lean AI read projection for getForAgent / getForAssistant', () => {
    it('skips heavy UI-only preparedView derivations while retaining AI-consumed fields and strict ACL boundaries', async () => {
      const preparedViewSpy = vi.spyOn(repo as any, 'preparedView');

      const assistantRes = await repo.getForAssistant(actor, workspaceId);
      expect(preparedViewSpy).not.toHaveBeenCalled();
      expect(assistantRes.workspace.access?.role).toBe('member');
      expect(assistantRes.workspace.access?.teamViews).toBeUndefined();
      expect(assistantRes.workspace.access?.manageableCustomerIds).toBeUndefined();
      expect(assistantRes.workspace.signatureReviewBindings).toBeUndefined();
      expect(assistantRes.workspace.commercialSampleLoanSources).toBeUndefined();
      expect(assistantRes.workspace.shipmentReleaseGates).toBeUndefined();
      expect(assistantRes.workspace.shipmentStockOptions).toBeUndefined();
      expect(assistantRes.workspace.materialIssueTargets).toBeUndefined();
      expect(assistantRes.workspace.materialDeliveryTargets).toBeUndefined();
      expect(assistantRes.workspace.financialDisposals).toBeUndefined();
      expect(assistantRes.workspace.scopedFabricAccess).toBeUndefined();
      expect(assistantRes.workspace.scopedFabricDestinations).toBeUndefined();
      expect(assistantRes.workspace.developmentIncomingAccess).toBeUndefined();
      expect(assistantRes.workspace.developmentTaskClosePlans).toBeUndefined();
      expect(assistantRes.workspace.developmentReferenceAccess).toBeUndefined();
      // 行级数据范围裁剪依然严格生效：不可见订单不在 state.orders 中
      const fullOrders = db.workspaces.get(workspaceId)!.state.orders;
      expect(assistantRes.workspace.state.orders.length).toBeLessThan(fullOrders.length);
      expect(assistantRes.workspace.state.orders.some(o => o.ownerId === 'other-sales')).toBe(false);

      // getForAgent 同样跳过 preparedView，同时完整保留 AI 工具真实消费的 developmentTaskClosePlans 与 developmentReferenceAccess
      const agentRes = await repo.getForAgent(actor, workspaceId);
      expect(preparedViewSpy).not.toHaveBeenCalled();
      expect(agentRes.workspace.signatureReviewBindings).toBeUndefined();
      expect(agentRes.workspace.commercialSampleLoanSources).toBeUndefined();
      expect(agentRes.workspace.shipmentReleaseGates).toBeUndefined();
      expect(agentRes.workspace.access?.teamViews).toBeUndefined();
      expect(agentRes.workspace.developmentTaskClosePlans).toBeDefined();
      expect(agentRes.workspace.developmentReferenceAccess).toBeDefined();

      // 验证 agentGet 对开发单仍可正常读取 taskClosePlan 而不出现 undefined/静默缺数据
      const firstDev = agentRes.workspace.state.devs[0];
      if (firstDev) {
        const readDev = agentGet(agentRes.workspace.state, agentRes.actor, 'development', firstDev.id, agentRes.workspace);
        expect(readDev.id).toBe(firstDev.id);
        expect(readDev).toHaveProperty('taskClosePlan');
      }
    });
  });

  describe('4. platformTaskWorker: single-tool lightweight read + parallel attachment extraction', () => {
    it('passes { lightweight: true } for read-only tools in invokePlatformTaskTool while keeping write/preview/task tools strongly checked', async () => {
      const readReqCalls: Array<unknown> = [];
      const fakeRepo = {
        platformTaskReadRequirements: vi.fn(async (_actor: AgentActor, opts?: { lightweight?: boolean }) => {
          readReqCalls.push(opts);
          return { beforeFinish: false, beforeWrite: false };
        }),
        reserveAgentTaskRequest: vi.fn(async () => undefined),
        recordAgentTaskRead: vi.fn(async () => undefined),
        getForAgent: vi.fn(async () => ({
          workspace: {
            id: workspaceId,
            name: 'W37 模拟公司',
            revision: 3,
            state: db.workspaces.get(workspaceId)!.state,
          },
          actor,
        })),
      } as unknown as MistRepository;

      const taskActor: AgentActor = {
        ...actor,
        actorKind: 'agent',
        agentExecutor: 'platform',
        agentMode: 'operate',
        agentWorkspaceId: workspaceId,
        agentTaskLease: {
          workspaceId,
          taskId: randomUUID(),
          runId: 'run-12345678',
          grantHash: 'h',
          serviceLease: { id: randomUUID(), workspaceId, hash: 'sh', ownerId: actor.userId, issuedAt: 1, expiresAt: Date.now() + 60_000 },
        },
      };

      // 只读工具 -> 传 { lightweight: true }
      await invokePlatformTaskTool(fakeRepo, taskActor, {
        id: 'step-read-1',
        plan: { name: 'bambook_query', arguments: { type: 'order' } },
        at: new Date().toISOString(),
      });
      await invokePlatformTaskTool(fakeRepo, taskActor, {
        id: 'step-read-2',
        plan: { name: 'bambook_manual', arguments: { query: '订单' } },
        at: new Date().toISOString(),
      });
      await invokePlatformTaskTool(fakeRepo, taskActor, {
        id: 'step-read-3',
        plan: { name: 'bambook_file_text', arguments: { fileId: 'attachment_99' } },
        at: new Date().toISOString(),
      });

      // 写 / 预演 / 任务控制工具 -> 不得传 lightweight（必须保持强校验！）
      await invokePlatformTaskTool(fakeRepo, taskActor, {
        id: 'step-task-status',
        plan: { name: 'bambook_task', arguments: { action: 'status' } },
        at: new Date().toISOString(),
      });
      await invokePlatformTaskTool(fakeRepo, taskActor, {
        id: 'step-preview-blocked',
        plan: { name: 'bambook_preview', arguments: { command: { type: 'company.reset', payload: {} } } },
        at: new Date().toISOString(),
      });
      await invokePlatformTaskTool(fakeRepo, taskActor, {
        id: 'step-exec-blocked',
        plan: { name: 'bambook_execute', arguments: { requestId: 'op-1', command: { type: 'company.reset', payload: {} } } },
        at: new Date().toISOString(),
      });

      expect(readReqCalls).toEqual([
        { lightweight: true },
        { lightweight: true },
        { lightweight: true },
        undefined,
        undefined,
        undefined,
      ]);
    });

    it('extracts multiple PDF/Office attachments in parallel in a single turn and isolates single-file extraction failures', async () => {
      vi.stubEnv('MIST_LOCAL_WORKSPACE', '1');
      vi.stubEnv('NODE_ENV', 'test');
      const localDir = await mkdtemp(path.join(tmpdir(), 'w37-parallel-att-'));
      try {
        let modelFacts: any = null;
        const complete = vi.fn(async (input: LlmCompletionInput) => {
          const text = String(input.messages[0].content);
          modelFacts = JSON.parse(text.slice(text.indexOf('{')));
          return JSON.stringify({
            name: 'bambook_task',
            arguments: { action: 'finish', outcome: 'succeeded', result: '已并行核对全部 3 份附件。' },
          });
        });

        const local = createMistLocalRuntime({ directory: localDir });
        const app = createMistServer(undefined, { local, agentTasks: { complete, tickMs: 3_600_000, pulseMs: 50 } });
        const worker = app.locals.platformTaskWorker as MistPlatformTaskWorker;
        const repository = app.locals.mistRepository as MistRepository;
        workers.push(worker);

        const human = request.agent(app);
        await human.get('/api/mist/session').expect(200);
        const ws = (await human.get('/api/mist/workspaces/default').expect(200)).body.workspace;
        const base = `/api/mist/workspaces/${ws.id}`;

        // 监视批量规划/落库与并发度
        const saveBatchSpy = vi.spyOn(repository, 'savePlatformTaskPlanBatch');
        const ackBatchSpy = vi.spyOn(repository, 'acknowledgePlatformTaskStepBatch');
        const origFileText = repository.fileText.bind(repository);
        let inFlight = 0;
        let maxInFlight = 0;
        let failSecond = false;
        vi.spyOn(repository, 'fileText').mockImplementation(async (...args) => {
          inFlight++;
          maxInFlight = Math.max(maxInFlight, inFlight);
          try {
            await new Promise(resolve => setTimeout(resolve, 25));
            const res = await origFileText(...args);
            if (failSecond && res.file.name === 'broken.pdf') {
              throw new MistApiError('FILE_PARSE_FAILED', '模拟单文件解析失败', 422);
            }
            return res;
          } finally {
            inFlight--;
          }
        });

        worker.start(3_600_000);

        // Case A: 3 个正常附件（2 PDF + 1 XLSX）→ 1 轮并行批量提取！
        const taskA = (await human.post(`${base}/personal-agent/tasks`)
          .field('task', JSON.stringify({ requestId: randomUUID(), name: '三附件并行', instructions: '并行核对三份附件内容。' }))
          .attach('attachments', makePdf('ATT-ALPHA-101', 1), 'alpha.pdf')
          .attach('attachments', makePdf('ATT-BETA-202', 1), 'beta.pdf')
          .attach('attachments', makeWorkbook([['Col'], ['ATT-GAMMA-303']]), 'gamma.xlsx')
          .expect(201)).body.item;

        await worker.tick();
        await worker.settled();

        expect(saveBatchSpy).toHaveBeenCalledTimes(1);
        expect(saveBatchSpy.mock.calls[0][1]).toHaveLength(3);
        expect(ackBatchSpy).toHaveBeenCalledTimes(1);
        expect(maxInFlight).toBeGreaterThanOrEqual(2);
        expect(complete).toHaveBeenCalledTimes(1);

        const readsA = modelFacts.history.recent.filter((s: any) => s.name === 'bambook_file_text');
        expect(readsA).toHaveLength(3);
        expect(readsA[0].result.text).toContain('ATT-ALPHA-101');
        expect(readsA[1].result.text).toContain('ATT-BETA-202');
        expect(readsA[2].result.text).toContain('ATT-GAMMA-303');
        expect((await human.get(`${base}/agent-tasks/${taskA.id}`).expect(200)).body.item.state).toBe('succeeded');

        // Case B: 单文件失败隔离 — 第 2 个附件抛错，第 1 和第 3 个附件照常提取成功且不死循环！
        saveBatchSpy.mockClear();
        ackBatchSpy.mockClear();
        complete.mockClear();
        modelFacts = null;
        failSecond = true;

        const taskB = (await human.post(`${base}/personal-agent/tasks`)
          .field('task', JSON.stringify({ requestId: randomUUID(), name: '失败隔离', instructions: '核对含坏文件的三份附件。' }))
          .attach('attachments', makePdf('GOOD-ONE-111', 1), 'good1.pdf')
          .attach('attachments', makePdf('WILL-FAIL-222', 1), 'broken.pdf')
          .attach('attachments', makeWorkbook([['Col'], ['GOOD-THREE-333']]), 'good3.xlsx')
          .expect(201)).body.item;

        await worker.tick();
        await worker.settled();

        expect(saveBatchSpy).toHaveBeenCalledTimes(1);
        expect(ackBatchSpy).toHaveBeenCalledTimes(1);
        expect(complete).toHaveBeenCalledTimes(1);
        const readsB = modelFacts.history.recent.filter((s: any) => s.name === 'bambook_file_text');
        expect(readsB).toHaveLength(3);
        expect(readsB[0].result.text).toContain('GOOD-ONE-111');
        expect(readsB[1].result).toMatchObject({ error: true, message: expect.stringContaining('模拟单文件解析失败') });
        expect(readsB[2].result.text).toContain('GOOD-THREE-333');
        expect((await human.get(`${base}/agent-tasks/${taskB.id}`).expect(200)).body.item.state).toBe('succeeded');
      } finally {
        await rm(localDir, { recursive: true, force: true });
      }
    });
  });

  describe('5. assistant.ts pageContext.recordLabel precise context injection & ACL isolation', () => {
    function buildAssistantFixture() {
      let idSeq = 0;
      const state = createMistState({ id: () => `ctx-${++idSeq}`, now: '2026-12-10T00:00:00Z', actorName: '跟单员' } as any, 'empty');
      // 构造 12 张订单，目标订单排在第 10 位（超出通用前 8 条截断）
      for (let i = 1; i <= 12; i++) {
        const num = String(i).padStart(3, '0');
        state.orders.push({
          id: `order-${i}`,
          code: `SO-2026-${num}`,
          type: '外贸订单',
          customer: `Customer ${i}`,
          customerId: `cust-${i}`,
          owner: '跟单员',
          ownerId: actor.userId,
          state: i === 10 ? '待确认出运' : '生产中',
          currency: 'USD',
          amount: 1000 * i,
          due: '2026-12-25',
          progress: 50,
          qty: 100 * i,
        } as any);
      }
      // 给第 10 张订单挂一张关联采购单
      state.fulfillment.purchases.push({
        id: 'po-for-10',
        code: 'PO-2026-010',
        orderId: 'order-10',
        supplier: '华东织厂',
        description: '主料',
        quantity: 500,
        unit: '米',
        price: 20,
        currency: 'CNY',
        due: '2026-12-18',
        received: 500,
        state: 'received',
      } as any);
      // 构造 10 个开发案，目标开发案排在第 10 位
      for (let i = 1; i <= 10; i++) {
        state.devs.push({
          id: `dev-${i}`,
          code: `DEV-2026-${String(i).padStart(3, '0')}`,
          name: `精纺夹克 ${i}`,
          customer: 'Customer 1',
          state: '待返样',
          due: '2026-12-28',
          owner: '跟单员',
          ownerId: actor.userId,
        } as any);
      }
      // 构造示例邮件（autoSkip=true），主题刻意和普通查询撞名，确保不被 recordLabel 注入
      state.email.messages.push({
        id: 'example-mail-1',
        accountId: 'acc-1',
        source: 'local',
        folder: 'inbox',
        subject: 'EXAMPLE-MAIL-TRAP',
        from: { name: 'Demo', address: 'demo@example.test' },
        to: [],
        at: '2026-12-01T00:00:00Z',
        read: false,
        body: '示例邮件正文',
        attachments: [],
        example: true,
      } as any);

      const complete = vi.fn(async () => '建议先确认订单 SO-2026-010 的出运排期。');
      const deps: MistAssistantDependencies = {
        providers: () => [{ id: 'mock', label: 'Mock', model: 'mock', apiKey: 'k', baseUrl: 'http://127.0.0.1:1' }] as any,
        subscription: () => null,
        complete,
      };
      const workspace = { id: workspaceId, ownerId: actor.userId, name: 'W37 公司', revision: 5, state, access: { role: 'owner' as const, canManageMembers: true, canManageCompany: true, hidden: [] } };
      return { workspace, complete, deps };
    }

    it('injects the 10th order (beyond top-8 fallback) and its linked purchase when sourceIds is empty and pageContext.recordLabel matches', async () => {
      const f = buildAssistantFixture();
      const res = await runMistAssistant({
        workspace: f.workspace,
        actor,
        body: {
          message: '这张订单下一步该做什么？',
          currentView: 'orders/detail',
          pageContext: {
            view: 'orders/detail',
            pageLabel: '订单详情',
            recordLabel: 'SO-2026-010',
            statusSummary: '待确认出运',
          },
        },
      }, f.deps);

      expect(res.sources[0]).toMatchObject({ id: 'orders:order-10', label: 'SO-2026-010', entityId: 'order-10' });
      expect(res.sources.some(s => s.id === 'purchases:po-for-10')).toBe(true);
      const sentFacts = JSON.parse(f.complete.mock.calls[0][0].messages[0].content.split('\n').slice(1).join('\n'));
      expect(sentFacts.sources[0]).toMatchObject({ sourceId: 'orders:order-10', order: 'SO-2026-010', state: '待确认出运' });

      // 即使问题本身不含“这张”字样（如纯问「下一步该做什么？」），详情页 recordLabel 仍精准命中当前单据！
      f.complete.mockClear();
      const resShort = await runMistAssistant({
        workspace: f.workspace,
        actor,
        body: {
          message: '下一步该做什么？',
          pageContext: {
            view: 'development/detail',
            pageLabel: '开发案详情',
            recordLabel: 'DEV-2026-010 精纺夹克 10',
          },
        },
      }, f.deps);
      expect(resShort.sources[0]).toMatchObject({ id: 'developments:dev-10', entityId: 'dev-10' });
    });

    it('strictly enforces ACL and row-scope isolation when a caller spoofs pageContext.recordLabel', async () => {
      const f = buildAssistantFixture();
      // 1) 无 orders:read 权限，伪造订单 recordLabel -> 0 命中、0 泄露！
      const noOrderActor = {
        ...actor,
        permissions: ['ai:chat', 'products:read'],
      } as unknown as TokenPayload;
      const resNoPerm = await runMistAssistant({
        workspace: f.workspace,
        actor: noOrderActor,
        body: {
          message: '这张订单金额是多少？',
          pageContext: { view: 'orders/detail', recordLabel: 'SO-2026-010' },
        },
      }, f.deps);
      expect(resNoPerm.sources.some(s => s.id === 'orders:order-10')).toBe(false);
      const sentFacts1 = JSON.parse(f.complete.mock.calls[0][0].messages[0].content.split('\n').slice(1).join('\n'));
      expect(JSON.stringify(sentFacts1.sources)).not.toContain('SO-2026-010');

      // 2) 经过真实 repository.getForAssistant 行级裁剪后，伪造他人名下被裁剪掉的订单号 -> 0 命中、0 泄露！
      f.complete.mockClear();
      const hiddenOrder = db.workspaces.get(workspaceId)!.state.orders.find((o: any) => o.ownerId === 'other-sales')!;
      expect(hiddenOrder).toBeTruthy();
      const scopedCtx = await repo.getForAssistant(actor, workspaceId);
      const resSpoofed = await runMistAssistant({
        ...scopedCtx,
        body: {
          message: '这张订单的金额与交期是什么？',
          pageContext: { view: 'orders/detail', recordLabel: hiddenOrder.code },
        },
      }, f.deps);
      expect(resSpoofed.sources.some(s => s.label === hiddenOrder.code)).toBe(false);
      const sentFacts2 = JSON.parse(f.complete.mock.calls[0][0].messages[0].content.split('\n').slice(1).join('\n'));
      expect(JSON.stringify(sentFacts2.sources)).not.toContain(hiddenOrder.code);

      // 3) 示例邮件（autoSkip=true）绝不会被 recordLabel 注入
      f.complete.mockClear();
      const mailActor = { ...actor, permissions: ['ai:chat', 'emails:read'] } as unknown as TokenPayload;
      const resExample = await runMistAssistant({
        workspace: f.workspace,
        actor: mailActor,
        body: {
          message: '这封邮件写了什么？',
          pageContext: { view: 'emails', recordLabel: 'EXAMPLE-MAIL-TRAP' },
        },
      }, f.deps);
      expect(resExample.sources).toEqual([]);
    });
  });
});
