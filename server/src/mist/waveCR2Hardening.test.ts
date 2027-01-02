import { describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import request from 'supertest';
import { createAuthService, type TokenPayload } from '../auth/service';
import { loadAgentApiKeyActors, parseAgentPrincipalBindings } from '../auth/agentPrincipal';
import { createMistState } from '../shared/mistWorkspace';
import { applyGarmentTrimTask, prepareTrimTaskNotice, trimTaskReadKeys } from '../shared/mistGarmentTrimTasks';
import { previewTeamScope } from '../shared/mistTeamScope';
import { agentQuery, registerAgentReadHiddenPartyHints } from './agentRead';
import { runQuoteCostAdvisor } from './quoteCostAdvisor';
import { createAdminRouter } from '../admin/route';
import { createApprovalRoutingService } from '../approvals/approvalRoutingService';
import { createOrderMainApprovalService } from '../orders/orderMainApprovalService';
import { createCompanyEmploymentService } from '../hr/companyEmploymentService';
import { ClaimTransactionError, readClaimApprovedFact } from '../claims/claimApprovalFact';

const SRC_DIR = path.resolve(__dirname, '..');
const readSrc = (rel: string) => fs.readFileSync(path.join(SRC_DIR, rel), 'utf8');

describe('Wave CR2 Backend 0-DDL Hardening (CR2-01..CR2-10)', () => {
  it('CR2-01: agentPrincipal binds single active company, rejects ambiguous multi-company without @companyId, and allows explicit userId@companyId', async () => {
    const prevMap = process.env.BAMBOOK_AGENT_API_KEY_MAP;
    const prevSingle = process.env.BAMBOOK_AGENT_API_KEY_ACTOR_ID;
    try {
      process.env.BAMBOOK_AGENT_API_KEY_MAP = 'k-single=u-one,k-multi-bad=u-two,k-multi-ok=u-two@comp-b';
      delete process.env.BAMBOOK_AGENT_API_KEY_ACTOR_ID;
      const parsed = parseAgentPrincipalBindings();
      expect(parsed).toEqual([
        { apiKey: 'k-single', userId: 'u-one' },
        { apiKey: 'k-multi-bad', userId: 'u-two' },
        { apiKey: 'k-multi-ok', userId: 'u-two', companyId: 'comp-b' },
      ]);

      const prisma: any = {
        company: { count: vi.fn().mockResolvedValue(2) },
        companyMember: {
          findMany: vi.fn(async ({ where }: any) => {
            if (where.userId === 'u-one') return [{ companyId: 'comp-a' }];
            if (where.userId === 'u-two') return [{ companyId: 'comp-a' }, { companyId: 'comp-b' }];
            return [];
          }),
        },
        userAccount: {
          findFirst: vi.fn(async ({ where, select }: any) => {
            const cid = select?.roles?.where?.role?.companyId;
            return {
              id: where.id,
              displayName: where.id,
              status: 'active',
              primaryDeptId: 'dept-global',
              roles: cid ? [{ roleId: `role-sales@${cid}`, departmentId: `dept-${cid}` }] : [],
            };
          }),
        },
        rolePermission: {
          findMany: vi.fn().mockResolvedValue([{ permission: { scope: 'orders:read' } }]),
        },
        userPermissionOverrides: {
          findMany: vi.fn().mockResolvedValue([]),
        },
      };

      const actors = await loadAgentApiKeyActors(prisma, new Set(['k-single', 'k-multi-bad', 'k-multi-ok']));
      expect(actors.get('k-single')?.companyId).toBe('comp-a');
      expect(actors.get('k-single')?.departmentIds).toEqual(['dept-comp-a']);
      expect(actors.get('k-multi-bad')).toBeUndefined();
      expect(actors.get('k-multi-ok')?.companyId).toBe('comp-b');
      expect(actors.get('k-multi-ok')?.roleIds).toEqual(['role-sales@comp-b']);
    } finally {
      if (prevMap === undefined) delete process.env.BAMBOOK_AGENT_API_KEY_MAP;
      else process.env.BAMBOOK_AGENT_API_KEY_MAP = prevMap;
      if (prevSingle === undefined) delete process.env.BAMBOOK_AGENT_API_KEY_ACTOR_ID;
      else process.env.BAMBOOK_AGENT_API_KEY_ACTOR_ID = prevSingle;
    }
  });

  it('CR2-02 & CR2-05: narrows permissionCeiling superAdmin check, registers raw hiddenPartyHints for agentRead, and excludes internal orders from customer hints', () => {
    const arSrc = readSrc('mist/agentRead.ts');
    const asSrc = readSrc('mist/assistant.ts');
    const repoSrc = readSrc('mist/repository.ts');

    expect(arSrc).not.toContain("actor.permissionCeiling.includes('users:admin')");
    expect(asSrc).not.toContain("actor.permissionCeiling.includes('users:admin')");
    expect(repoSrc).toContain('registerAgentReadHiddenPartyHints');
    expect(asSrc).toContain('hiddenPartyHints?: { customerNames?: readonly string[]; supplierNames?: readonly string[] }');

    // agentRead consumes registered hints on projected state without leaking hidden supplier or redacting internal team
    const state = createMistState({ id: () => 'id', now: '2027-01-01T08:00:00Z', actorName: '测试' }, 'empty');
    state.orders.push({
      id: 'ord-int',
      code: 'SO-INT-01',
      type: 'fabric',
      customerId: '',
      customer: '成衣一部内部团队',
      season: '',
      lines: 1,
      qty: 10,
      amount: 100,
      currency: 'CNY',
      due: '2027-02-01',
      progress: 0,
      state: '已批准',
      tone: 'ok',
      owner: 'A',
      img: 'fabric',
      checklist: [],
      handoffAt: null,
      createdAt: '2027-01-01T00:00:00Z',
      updatedAt: '2027-01-01T00:00:00Z',
      governance: { status: 'approved', contract: { kind: 'internal', receiver: '成衣一部内部团队' } } as any,
    });
    state.tasks.push({
      id: 'task-1',
      title: '跟进机密工厂与成衣一部内部团队交付',
      due: '2027-01-10',
      done: false,
      assigneeIds: ['u-agent'],
    });
    registerAgentReadHiddenPartyHints(state, { customerNames: ['保密客户集团'], supplierNames: ['机密工厂'] });
    const actor: TokenPayload = {
      userId: 'u-agent',
      roles: ['role-sales'],
      permissions: ['orders:read'],
      departmentIds: [],
      actorKind: 'agent',
    } as any;
    const queried = agentQuery(state, actor, { type: 'todo_task' });
    const titles = (queried.results ?? []).map((x: any) => String(x.title || x.label || x.summary || ''));
    expect(titles.length).toBeGreaterThan(0);
    expect(titles.some((t: string) => t.includes('机密工厂'))).toBe(false);
    expect(titles.some((t: string) => t.includes('成衣一部内部团队'))).toBe(true);
  });

  it('CR2-03: admin role write endpoints verify live owner inside transaction and bound findMany calls', async () => {
    const token = createAuthService().signToken({
      userId: 'owner-1',
      companyId: '00000000-0000-4000-8000-000000000001',
      roles: ['owner'],
      roleIds: ['role-super-admin@00000000-0000-4000-8000-000000000001'],
      permissions: ['*'],
      departmentIds: [],
    } as any);
    const tx: any = {
      $queryRaw: vi.fn().mockResolvedValue([{ id: '1' }]),
      userAccount: {
        findUnique: vi.fn().mockResolvedValue({ id: 'owner-1', status: 'active', deletedAt: null, platformRole: null, metadata: {} }),
      },
      companyMember: {
        findUnique: vi.fn().mockResolvedValue({ status: 'active' }),
      },
      // Owner has been demoted to sales in DB after JWT was issued
      userRole: {
        findMany: vi.fn().mockResolvedValue([{ roleId: 'role-sales@00000000-0000-4000-8000-000000000001', role: { id: 'role-sales@00000000-0000-4000-8000-000000000001', code: 'role-sales' } }]),
      },
      role: { findMany: vi.fn().mockResolvedValue([]), create: vi.fn() },
      rolePermission: { createMany: vi.fn() },
      auditLog: { create: vi.fn() },
    };
    const prisma: any = {
      role: { findMany: vi.fn().mockResolvedValue([]) },
      permission: { findMany: vi.fn().mockResolvedValue([{ id: 'p1', scope: 'orders:read' }]) },
      $transaction: vi.fn(async (fn: any) => fn(tx)),
    };
    const app = express();
    app.use(express.json());
    app.use('/admin', createAdminRouter({ prisma }));
    const res = await request(app)
      .post('/admin/roles')
      .set('Authorization', `Bearer ${token}`)
      .send({ name: '临时岗位', permissions: ['orders:read'] });
    expect(res.status).toBe(403);
    expect(tx.role.create).not.toHaveBeenCalled();

    const adminSrc = readSrc('admin/route.ts');
    expect(adminSrc).toContain('async function assertLiveOwnerInTx');
    expect(adminSrc).toContain('async function findManyChunkedIn');
  });

  it('CR2-04: quoteCostAdvisor merges hiddenPartyHints and masks both input free text and LLM narrative outputs', async () => {
    const state = createMistState({ id: () => 'id', now: '2027-01-01T08:00:00Z', actorName: '测试' }, 'empty');
    state.market.quotations.push({
      id: 'q1',
      code: 'QT-2027-001',
      customerId: 'c1',
      customer: '已隐藏',
      currency: 'USD',
      deliveryTerms: 'FOB',
      paymentTerms: 'T/T',
      validUntil: '2027-02-01',
      season: 'SS27',
      status: 'Draft',
      lines: [{ id: 'l1', style: 'ST-01', name: '精纺衬衫', specification: '纯棉', qty: 100, unit: '件', price: 20 }],
    } as any);
    const actor: TokenPayload = {
      userId: 'u1',
      roles: ['role-sales'],
      permissions: ['ai:chat', 'quotations:read', 'quotations:write', 'sensitive:cost'],
      departmentIds: [],
    } as any;
    const { quotationCostingTarget } = await import('../shared/mistQuotationCosting');
    const expectedTarget = quotationCostingTarget(state.market.quotations[0], state.market.quotations[0].lines[0], { hideTrialCost: true });
    let capturedPrompt = '';
    const res = await runQuoteCostAdvisor(
      {
        workspace: { id: 'ws1', name: '公司', ownerId: 'u1', revision: 3, state } as any,
        actor,
        hiddenPartyHints: { customerNames: ['保密买家集团'], supplierNames: ['绝密合作纱厂'] },
        body: {
          quotationId: 'q1',
          lineId: 'l1',
          expectedTarget,
          expectedRevision: 3,
          consent: true,
          input: {
            mode: 'breakdown',
            currency: 'USD',
            unit: '件',
            sourceSpecification: '纯棉精纺',
            supplierId: '',
            supplierPrice: '',
            sourceDate: '2027-01-01',
            sourceValidUntil: '',
            sourceTerms: 'FOB',
            basis: '参考绝密合作纱厂和保密买家集团口径',
            fileIds: [],
            components: [
              {
                kind: 'cmt',
                description: '绝密合作纱厂报价拆解',
                quantity: '1',
                unit: '件',
                unitPrice: '10',
                lossPercent: '0',
                basis: '绝密合作纱厂提供',
                outsideSupplierPrice: false,
              },
            ],
            method: 'markup',
            targetPercent: '20',
            strategyBasis: '保密买家集团常规毛利',
            proposedPrice: '14',
          },
        },
      },
      {
        providers: () => [{ id: 'test', model: 'test', baseUrl: 'https://invalid.test/v1', apiKey: 'not-a-real-key' }],
        complete: async (prompt: any) => {
          capturedPrompt = JSON.stringify(prompt);
          return JSON.stringify({
            summary: '针对保密买家集团与绝密合作纱厂，建议使用 bearer sk-secret12345678901234567890 核对。',
            risks: ['绝密合作纱厂交期波动'],
            questions: ['确认保密买家集团付款节奏'],
            evidenceIds: ['quote-line:q1:l1'],
            strategy: null,
          });
        },
      } as any,
    );
    expect(capturedPrompt).not.toContain('保密买家集团');
    expect(capturedPrompt).not.toContain('绝密合作纱厂');
    expect(res.advice.summary).not.toContain('保密买家集团');
    expect(res.advice.summary).not.toContain('绝密合作纱厂');
    expect(res.advice.summary).not.toContain('sk-secret');
    expect(res.advice.risks[0]).not.toContain('绝密合作纱厂');
    expect(res.advice.questions[0]).not.toContain('保密买家集团');
  });

  it('CR2-06, CR2-07 & CR2-08: review file projection, trim task party guards (with internal/confirm exemptions), and teamScope agent block + preview masking', () => {
    const repoSrc = readSrc('mist/repository.ts');
    expect(repoSrc).toContain('projectReviewFileName(file.name)');
    expect(repoSrc).toContain('return {file:{...current.file,name:current.safeName},bytes};');
    expect(repoSrc).toContain("if (isAgentActor(prior)) fail('FORBIDDEN', '小组数据范围配置仅允许本人直接会话查看', 403);");
    expect(repoSrc).toContain("if (isAgentActor(prior)) fail('FORBIDDEN', '小组数据范围预览仅允许本人直接会话操作', 403);");
    expect(repoSrc).toContain('hideCustomerNames: !canReadRelations');

    // CR2-07: trim task notice & save block archived/held supplier & external customer, while keeping internal dev & confirm exempt
    const state = createMistState({ id: () => 'id', now: '2027-01-01T08:00:00Z', actorName: '开发' }, 'empty');
    state.settings.companyProfile = { legalName: '青屿纺织', address: '上海', phone: '123' } as any;
    state.market.suppliers.push({ id: 'sup-1', code: 'S1', name: '纽扣厂', type: '辅料厂', status: 'active', contacts: [] } as any);
    state.market.relations.push(
      { id: 'rel-c1', name: '冻结客户', category: 'Customer', customerId: 'cust-1', status: 'active', hold: { reason: '逾期', at: '2027-01-01', actor: '财务' }, aliases: [], contacts: [], country: '', address: '', note: '', fileIds: [] } as any,
    );
    state.devs.push({
      id: 'dev-ext', code: 'DEV-1', name: '风衣开发', customerId: 'cust-1', customer: '冻结客户',
      values: { domain: 'garment', initiator: 'customer' }, trimTasks: [],
    } as any);
    state.devs.push({
      id: 'dev-int', code: 'DEV-2', name: '内部打样', customerId: 'cust-1', customer: '',
      values: { domain: 'garment', initiator: 'internal' }, trimTasks: [],
    } as any);
    const ctx: any = { id: () => 't-1', now: '2027-01-01T08:00:00Z', actorName: '开发', actorId: 'u1', can: () => true };
    // External held customer blocked on save
    expect(() => applyGarmentTrimTask(state, {
      type: 'development.trimTask.save',
      payload: { devId: 'dev-ext', requirements: '牛角扣', supplierId: 'sup-1', contact: '王', quantity: '10', unit: '粒', dueDate: '2027-01-20', fileIds: [] },
    }, ctx)).toThrow();
    // Internal dev exempt from external customer hold
    const saved = applyGarmentTrimTask(state, {
      type: 'development.trimTask.save',
      payload: { devId: 'dev-int', requirements: '牛角扣', supplierId: 'sup-1', contact: '王', quantity: '10', unit: '粒', dueDate: '2027-01-20', fileIds: [] },
    }, ctx);
    expect(saved.id).toBe('t-1');
    const noticeSnap = prepareTrimTaskNotice(state, { devId: 'dev-int', taskId: 't-1' }, ctx);
    state.devs[1].trimTasks![0].notices.push({ fileId: 'f-n1', noticeNo: noticeSnap.noticeNo, generatedAt: noticeSnap.generatedAt, snapshot: noticeSnap });
    // Pause supplier -> prepareTrimTaskNotice & reassigning to blocked supplier fail, while confirm (on already-issued notice) & retaining original supplier for text edit stay exempt (W37)
    state.market.suppliers.push({ id: 'sup-2', code: 'S2', name: '停用拉链厂', type: '辅料厂', status: 'blocked', contacts: [] } as any);
    state.market.suppliers[0].status = 'blocked';
    expect(() => prepareTrimTaskNotice(state, { devId: 'dev-int', taskId: 't-1' }, ctx)).toThrow();
    expect(() => applyGarmentTrimTask(state, {
      type: 'development.trimTask.save',
      payload: { devId: 'dev-int', taskId: 't-1', requirements: '改派停用厂', supplierId: 'sup-2', contact: '王', quantity: '10', unit: '粒', dueDate: '2027-01-20', fileIds: [] },
    }, ctx)).toThrow();
    expect(() => applyGarmentTrimTask(state, {
      type: 'development.trimTask.save',
      payload: { devId: 'dev-int', taskId: 't-1', requirements: '牛角扣', supplierId: 'sup-1', contact: '王', quantity: '10', unit: '粒', dueDate: '2027-01-20', fileIds: [] },
    }, ctx)).not.toThrow();
    expect(() => applyGarmentTrimTask(state, {
      type: 'development.trimTask.confirm',
      payload: { devId: 'dev-int', taskId: 't-1', name: '牛角扣成品', specification: '18L', color: '黑', fileIds: [] },
    }, ctx)).not.toThrow();

    // CR2-08: previewTeamScope hides customer name in warning when hideCustomerNames=true
    const tsState = createMistState({ id: () => 'id', now: '2027-01-01T08:00:00Z', actorName: 'HR' }, 'empty');
    tsState.customers.push({ id: 'c-secret', code: 'CS', name: '绝密客户' } as any);
    tsState.orders.push(
      { id: 'o-f', code: 'OF', type: 'fabric', customerId: 'c-secret', customer: '绝密客户' } as any,
      { id: 'o-g', code: 'OG', type: 'garment', customerId: 'c-secret', customer: '绝密客户' } as any,
    );
    const prev = previewTeamScope(tsState, { conditions: [{ id: 'cond1', customerId: 'c-secret' }], picks: [], exclusions: [] }, { hideCustomerNames: true });
    expect(prev.warnings.length).toBe(1);
    expect(prev.warnings[0]).not.toContain('绝密客户');
    expect(prev.counts.order).toBe(2);
  });

  it('CR2-09 & CR2-10: claim/routing/orderMainApproval/hr enforce caps (503), deterministic tie-breakers, and lock-inside live actor checks', async () => {
    // CR2-09a: readClaimApprovedFact overflow 503
    const fakeTx: any = {
      $queryRawUnsafe: vi.fn().mockResolvedValue([]),
      company: { count: vi.fn().mockResolvedValue(0) },
      approvalRequest: { findMany: vi.fn().mockResolvedValue(Array.from({ length: 201 }, (_, i) => ({ id: `a${i}`, status: 'rejected' }))) },
    };
    await expect(readClaimApprovedFact(fakeTx, { id: 'disp-1' }, { id: 'case-1' })).rejects.toMatchObject({ statusCode: 503 });

    // CR2-09b: approvalRoutingService overflow 503
    const routing = createApprovalRoutingService({
      prisma: {
        userAccount: { findFirst: vi.fn().mockResolvedValue({ id: 'req-1', primaryDeptId: null }) },
        department: { findUnique: vi.fn().mockResolvedValue(null) },
        userRole: {
          findMany: vi.fn()
            .mockResolvedValueOnce([])
            .mockResolvedValueOnce(Array.from({ length: 501 }, (_, i) => ({ userId: `u${i}` }))),
        },
      } as any,
      companyId: '00000000-0000-4000-8000-000000000001',
    });
    await expect(routing.resolveOrderMainReviewers('req-1')).rejects.toMatchObject({ statusCode: 503 });

    // CR2-09c: orderMainApprovalService replaceAuthorityConfig blocks disabled actor inside transaction
    const oma = createOrderMainApprovalService({
      $transaction: vi.fn(async (fn: any) => fn({
        $queryRaw: vi.fn().mockResolvedValue([]),
        company: { count: vi.fn().mockResolvedValue(1) },
        userAccount: { findUnique: vi.fn().mockResolvedValue({ id: 'actor-1', status: 'disabled', deletedAt: null, platformRole: null }) },
      })),
    } as any);
    await expect(oma.replaceAuthorityConfig({
      businessLine: 'fabric',
      userIds: [],
      actorId: 'actor-1',
      companyId: '00000000-0000-4000-8000-000000000001',
    })).rejects.toMatchObject({ statusCode: 403 });

    // CR2-10: companyEmploymentService listProfiles overflow 503 + assertActiveActor platformAdmin & live hr:write check
    const hrOverflow = createCompanyEmploymentService({
      employeeProfile: { findMany: vi.fn().mockResolvedValue(Array.from({ length: 501 }, (_, i) => ({ id: `ep-${i}`, employeeNo: `E${i}`, user: { roles: [] } }))) },
    } as any, '00000000-0000-4000-8000-000000000001', 'actor-1');
    await expect(hrOverflow.listProfiles()).rejects.toMatchObject({ statusCode: 503 });

    const hrRevokedPlatform = createCompanyEmploymentService({
      $transaction: vi.fn(async (fn: any) => fn({
        $queryRaw: vi.fn().mockResolvedValue([]),
        company: { findUnique: vi.fn().mockResolvedValue({ id: '00000000-0000-4000-8000-000000000001', status: 'active' }) },
        userAccount: { findUnique: vi.fn().mockResolvedValue({ id: 'plat-1', status: 'active', deletedAt: null, platformRole: null }) },
      })),
    } as any, '00000000-0000-4000-8000-000000000001', 'plat-1', { actorIsPlatformCompany: true });
    await expect(hrRevokedPlatform.deleteProfile('u-target')).rejects.toMatchObject({ statusCode: 403 });

    const hrSrc = readSrc('hr/companyEmploymentService.ts');
    expect(hrSrc).toContain("orderBy: [{ employeeNo: 'asc' }, { id: 'asc' }]");
    expect(hrSrc).toContain("orderBy: [{ effectiveDate: 'desc' }, { createdAt: 'desc' }, { id: 'desc' }]");
    expect(hrSrc).toContain('liveCanAssignJobs');
    expect(hrSrc).toContain('actorRow.user.roles.length > 200');
  });

  it('Red-team Part A polish (B-1..B-9): malformed @ targets, ClaimTransactionError 503, inactive company 409, trimTaskReadKeys customer keys, allowedKinds preview, and unified hiddenPartyHints', async () => {
    // B-3: reject malformed @comp-a & u@c1@c2, support userId@companyId in single actor env
    const prevMap = process.env.BAMBOOK_AGENT_API_KEY_MAP;
    const prevSingle = process.env.BAMBOOK_AGENT_API_KEY_ACTOR_ID;
    const prevSdk = process.env.BAMBOOK_SDK_KEY;
    try {
      process.env.BAMBOOK_AGENT_API_KEY_MAP = 'k-bad1=@comp-a,k-bad2=u@c1@c2,k-ok=u1@comp-a';
      delete process.env.BAMBOOK_AGENT_API_KEY_ACTOR_ID;
      expect(parseAgentPrincipalBindings()).toEqual([{ apiKey: 'k-ok', userId: 'u1', companyId: 'comp-a' }]);

      delete process.env.BAMBOOK_AGENT_API_KEY_MAP;
      process.env.BAMBOOK_AGENT_API_KEY_ACTOR_ID = 'u-single@comp-z';
      process.env.BAMBOOK_SDK_KEY = 'sdk-test-key-b3';
      expect(parseAgentPrincipalBindings()).toEqual([{ apiKey: 'sdk-test-key-b3', userId: 'u-single', companyId: 'comp-z' }]);
    } finally {
      if (prevMap === undefined) delete process.env.BAMBOOK_AGENT_API_KEY_MAP; else process.env.BAMBOOK_AGENT_API_KEY_MAP = prevMap;
      if (prevSingle === undefined) delete process.env.BAMBOOK_AGENT_API_KEY_ACTOR_ID; else process.env.BAMBOOK_AGENT_API_KEY_ACTOR_ID = prevSingle;
      if (prevSdk === undefined) delete process.env.BAMBOOK_SDK_KEY; else process.env.BAMBOOK_SDK_KEY = prevSdk;
    }

    // B-8: readClaimApprovedFact overflow throws ClaimTransactionError with statusCode 503
    const overflowTx: any = {
      $queryRawUnsafe: vi.fn().mockResolvedValue([]),
      company: { count: vi.fn().mockResolvedValue(0) },
      approvalRequest: { findMany: vi.fn().mockResolvedValue(Array.from({ length: 201 }, (_, i) => ({ id: `a${i}`, status: 'rejected' }))) },
    };
    await expect(readClaimApprovedFact(overflowTx, { id: 'disp-1' }, { id: 'case-1' }))
      .rejects.toSatisfy((err: unknown) => err instanceof ClaimTransactionError && err.code === 'SERVICE_UNAVAILABLE' && err.statusCode === 503);

    // B-2: orderMainApprovalService rejects inactive company (409) & actor without users:admin (403)
    const omaInactive = createOrderMainApprovalService({
      $transaction: vi.fn(async (fn: any) => fn({
        $queryRaw: vi.fn().mockResolvedValue([]),
        company: { count: vi.fn().mockResolvedValue(1), findUnique: vi.fn().mockResolvedValue({ status: 'suspended' }) },
      })),
    } as any);
    await expect(omaInactive.replaceAuthorityConfig({
      businessLine: 'fabric',
      userIds: [],
      actorId: 'actor-1',
      companyId: '00000000-0000-4000-8000-000000000001',
    })).rejects.toMatchObject({ code: 'COMPANY_INACTIVE', statusCode: 409 });

    const omaRevokedPerm = createOrderMainApprovalService({
      $transaction: vi.fn(async (fn: any) => fn({
        $queryRaw: vi.fn().mockResolvedValue([]),
        company: { count: vi.fn().mockResolvedValue(1), findUnique: vi.fn().mockResolvedValue({ status: 'active' }) },
        userAccount: { findUnique: vi.fn().mockResolvedValue({ id: 'actor-1', status: 'active', deletedAt: null, platformRole: null }) },
        companyMember: { findUnique: vi.fn().mockResolvedValue({ status: 'active' }) },
        userRole: { findMany: vi.fn().mockResolvedValue([{ roleId: 'role-sales' }]) },
        rolePermission: { findMany: vi.fn().mockResolvedValue([{ permission: { scope: 'orders:write' } }]) },
      })),
    } as any);
    await expect(omaRevokedPerm.replaceAuthorityConfig({
      businessLine: 'fabric',
      userIds: [],
      actorId: 'actor-1',
      companyId: '00000000-0000-4000-8000-000000000001',
    })).rejects.toMatchObject({ code: 'FORBIDDEN', statusCode: 403 });

    // B-6: trimTaskReadKeys includes customer relation keys and dev values/customerId
    const trimState = createMistState({ id: () => 'id', now: '2027-01-01T08:00:00Z', actorName: '开发' }, 'empty');
    trimState.market.relations.push({ id: 'rel-cust-1', customerId: 'cust-9', category: 'Customer', name: '品牌A' } as any);
    trimState.devs.push({ id: 'dev-9', customerId: 'cust-9', trimTasks: [] } as any);
    const keys = trimTaskReadKeys(trimState, { type: 'development.trimTask.save', payload: { devId: 'dev-9', supplierId: 'sup-1' } });
    expect(keys).toContainEqual(['k:devs', 'i:dev-9', 'k:values']);
    expect(keys).toContainEqual(['k:devs', 'i:dev-9', 'k:customerId']);
    expect(keys).toContainEqual(['k:market', 'k:relations', 'i:rel-cust-1']);

    // B-7: previewTeamScope allowedKinds filters items before 200 cap
    const scopeState = createMistState({ id: () => 'id', now: '2027-01-01T08:00:00Z', actorName: 'HR' }, 'empty');
    scopeState.customers.push({ id: 'c1', code: 'C1', name: '客户A' } as any);
    for (let i = 0; i < 205; i++) {
      scopeState.devs.push({ id: `d-${i}`, code: `DEV-${i}`, name: `开发${i}`, customerId: 'c1', values: { domain: 'fabric' } } as any);
    }
    scopeState.orders.push({ id: 'o-1', code: 'SO-1', type: 'fabric', customerId: 'c1', customer: '客户A' } as any);
    const filtered = previewTeamScope(
      scopeState,
      { conditions: [{ id: 'c', customerId: 'c1' }], picks: [], exclusions: [] },
      { allowedKinds: new Set(['order']) },
    );
    expect(filtered.items).toHaveLength(1);
    expect(filtered.items[0].kind).toBe('order');

    // B-4, B-5, B-9 source contracts
    const repoSrc = readSrc('mist/repository.ts');
    const qcaSrc = readSrc('mist/quoteCostAdvisor.ts');
    const asSrc = readSrc('mist/assistant.ts');
    expect(repoSrc).toContain('const hiddenPartyHints=collectHiddenPartyNamesForActor(row.state,actor)');
    expect(repoSrc).toContain('collectCompanyBankMaskHints(row.state)');
    expect(repoSrc).toContain('allowedKinds');
    expect(qcaSrc).toContain('sources: sources.map((s) => ({ ...s, label: maskAdvisorText(s.label) }))');
    expect(asSrc).toContain('const maskReplyParty =');
  });
});
