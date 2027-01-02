import express from 'express';
import request from 'supertest';
import { describe, expect, it, vi } from 'vitest';
import { createAuthService, type TokenPayload } from '../auth/service';
import { setDefaultAgentApiKeyActors } from '../auth/agentPrincipal';
import { createPermissionService, loadEffectivePermissionScopes } from '../auth/permissionService';
import { createHRRouter } from '../hr/route';
import { createPlatformRouter } from '../platform/route';
import { createPlatformCompanySettings } from '../platform/companySettings';
import { createOrderMainApprovalService } from '../orders/orderMainApprovalService';
import { createMistRouter } from './route';
import { MistRepository } from './repository';
import { MistApiError } from './errors';
import { letterOfCreditFileIds, restrictedSensitiveFiles, sensitiveOriginalFileIds } from './filePrivacy';
import { projectState } from './access';
import { agentGet, agentQuery } from './agentRead';
import { buildDailyBriefFacts } from './dailyBrief';
import { runMistAssistant, type MistAssistantDependencies } from './assistant';
import { applyMistCommand, createMistState, type MistContext, type MistState } from '../shared/mistWorkspace';

const COMPANY_ID = '00000000-0000-4000-8000-0000000000a1';
const WS_ID = '00000000-0000-4000-8000-0000000000b1';

function makeActor(permissions: string[], extra: Partial<TokenPayload> & { actorKind?: 'agent' } = {}): TokenPayload {
  return {
    userId: extra.userId ?? 'u-cm2',
    displayName: extra.displayName ?? '测试账号',
    roles: extra.roles ?? [],
    permissions,
    departmentIds: extra.departmentIds ?? [],
    companyId: extra.companyId ?? COMPANY_ID,
    authorizationLoaded: true,
    ...(extra.actorKind ? { actorKind: extra.actorKind } : {}),
  } as TokenPayload;
}

function makeState(): MistState {
  let seq = 0;
  const ctx: MistContext = { id: () => `cm2-${++seq}`, now: '2026-06-15T04:00:00Z', actorName: '测试员', actorId: 'u-cm2' };
  const s = createMistState(ctx, 'empty');
  s.customers = [
    { id: 'c-secret', code: 'C-SEC', name: 'NordicSilk AB', country: 'Sweden', city: 'Stockholm', currency: 'USD', creditLimit: 0, status: 'active' } as any,
  ];
  s.market.suppliers = [
    { id: 's-ok', code: 'S-OK', name: '盛泽精纺厂', type: '面料厂', country: '中国', defaultCurrency: 'CNY', status: 'active', contacts: [] } as any,
    { id: 's-paused', code: 'S-PAU', name: '暂停印染厂', type: '印染厂', country: '中国', defaultCurrency: 'CNY', status: 'paused', statusFrom: '2026-05-01', blockReason: '整改', contacts: [] } as any,
    { id: 's-arch', code: 'S-ARC', name: '归档外协厂', type: '面料厂', country: '中国', defaultCurrency: 'CNY', status: 'active', contacts: [] } as any,
    { id: 's-held', code: 'S-HLD', name: '冻结外协厂', type: '面料厂', country: '中国', defaultCurrency: 'CNY', status: 'active', contacts: [] } as any,
  ];
  s.market.relations = [
    { id: 'rel-c', name: 'NordicSilk AB', category: 'Customer', customerId: 'c-secret', supplierId: '', status: 'active', aliases: ['NordicAlias'] } as any,
    { id: 'rel-s-ok', name: '盛泽精纺厂', category: 'Supplier', customerId: '', supplierId: 's-ok', status: 'active', aliases: ['PR', 'ShengzeMill'] } as any,
    { id: 'rel-s-arch', name: '归档外协厂', category: 'Supplier', customerId: '', supplierId: 's-arch', status: 'archived', aliases: [] } as any,
    { id: 'rel-s-held', name: '冻结外协厂', category: 'Supplier', customerId: '', supplierId: 's-held', status: 'active', hold: { reason: '合规冻结', at: '2026-06-01T00:00:00Z', actor: '主管' }, aliases: [] } as any,
  ];
  return s;
}

describe('Wave CM2 Backend 0-DDL Hardening (CM2-01..CM2-10)', () => {
  it('CM2-01: HR router rejects agent tokens, platformOnly sessions, and blank/invalid companyId across all endpoints including /teams/mine', async () => {
    const auth = createAuthService();
    const prisma: any = {
      employeeProfile: { findMany: vi.fn(async () => []), create: vi.fn() },
      teamMember: { findMany: vi.fn(async () => []) },
    };
    const app = express();
    app.use(express.json());
    app.use('/hr', createHRRouter({ prisma, requireAuth: true, apiKeys: new Set(['hr-agent-api-key-cm2']) }));

    const agentTok = auth.signToken({
      userId: 'u-agent', displayName: 'Agent', roles: ['owner'], permissions: ['hr:read', 'hr:write'],
      departmentIds: [], companyId: COMPANY_ID, actorKind: 'agent',
    } as any);
    const platformOnlyTok = auth.signToken({
      userId: 'u-plat', displayName: 'Platform', roles: ['owner'], permissions: ['hr:read'],
      departmentIds: [], platformOnly: true,
    } as any);
    const blankCompanyTok = auth.signToken({
      userId: 'u-blank', displayName: 'Blank', roles: ['owner'], permissions: ['hr:read'],
      departmentIds: [], companyId: '   ',
    } as any);
    const splitBrainTok = auth.signToken({
      userId: 'u-split', displayName: 'Split', roles: ['owner'], permissions: ['hr:read'],
      departmentIds: [], platformCompany: { companyId: COMPANY_ID, companyName: 'Test', startedAt: '2026-06-01T00:00:00Z' },
    } as any);

    setDefaultAgentApiKeyActors(new Map([['hr-agent-api-key-cm2', {
      userId: 'u-apikey-agent', displayName: 'API Key Agent', roles: ['owner'], permissions: ['hr:read', 'hr:write'],
      departmentIds: [], companyId: COMPANY_ID, authorizationLoaded: true,
    } as any]]));
    try {
      for (const [method, url] of [['get', '/hr/employees'], ['get', '/hr/teams/mine'], ['post', '/hr/employees']] as const) {
        const r1 = await (request(app) as any)[method](url).set('Authorization', `Bearer ${agentTok}`).send({});
        expect(r1.status).toBe(403);
        expect(r1.body.error).toBe('FORBIDDEN');

        const r2 = await (request(app) as any)[method](url).set('Authorization', `Bearer ${platformOnlyTok}`).send({});
        expect(r2.status).toBe(403);

        const r3 = await (request(app) as any)[method](url).set('Authorization', `Bearer ${blankCompanyTok}`).send({});
        expect(r3.status).toBe(403);

        const r4 = await (request(app) as any)[method](url).set('X-Bambook-API-Key', 'hr-agent-api-key-cm2').send({});
        expect(r4.status).toBe(403);
        expect(r4.body.error).toBe('FORBIDDEN');

        const r5 = await (request(app) as any)[method](url).set('Authorization', `Bearer ${splitBrainTok}`).send({});
        expect(r5.status).toBe(403);
        expect(r5.body.error).toBe('TENANT_ROUTE_UNAVAILABLE');
      }
    } finally {
      setDefaultAgentApiKeyActors(new Map());
    }
    expect(prisma.employeeProfile.findMany).not.toHaveBeenCalled();
    expect(prisma.teamMember.findMany).not.toHaveBeenCalled();
  });

  it('CM2-02: Mist router blocks bare Bearer agent JWT on non-whitelisted routes & enforces currentActor on /market/quotes; repository blocks agent decideReview/mailSnapshot/executeMail', async () => {
    const currentActor = vi.fn(async () => {
      throw new MistApiError('UNAUTHORIZED', '会话已失效', 401);
    });
    const fakeRepo: any = {
      currentActor,
      list: vi.fn(async () => []),
      decideReview: vi.fn(),
    };
    const app = express();
    app.use(express.json());
    app.use('/api/mist', createMistRouter({
      repository: fakeRepo,
      authenticate: (req: any, _res, next) => {
        req.actor = makeActor(['orders:read', 'orders:approve', 'emails:write'], { actorKind: 'agent' });
        next();
      },
    }));

    // Bare Bearer agent JWT on non-whitelisted write route -> 403 AGENT_FORBIDDEN
    const rBlocked = await request(app).post(`/api/mist/workspaces/${WS_ID}/reviews/order:o1/decision`).send({
      requestId: 'req-12345678', expectedRevision: 1, decision: 'rejected', note: 'reject',
    });
    expect(rBlocked.status).toBe(403);
    expect(rBlocked.body.error).toMatchObject({ code: 'AGENT_FORBIDDEN' });

    // Bare Bearer agent JWT on GET /market/quotes is also blocked by agentRouteAllowed -> 403 AGENT_FORBIDDEN
    const rQuotesAgent = await request(app).get('/api/mist/market/quotes');
    expect(rQuotesAgent.status).toBe(403);
    expect(rQuotesAgent.body.error).toMatchObject({ code: 'AGENT_FORBIDDEN' });

    // Human actor on GET /market/quotes MUST always call repository.currentActor (revoked -> 401)
    const appHuman = express();
    appHuman.use(express.json());
    appHuman.use('/api/mist', createMistRouter({
      repository: fakeRepo,
      authenticate: (req: any, _res, next) => {
        req.actor = makeActor(['orders:read']);
        next();
      },
    }));
    const rQuotesHuman = await request(appHuman).get('/api/mist/market/quotes');
    expect(currentActor).toHaveBeenCalledTimes(1);
    expect(rQuotesHuman.status).toBe(401);

    // Repository-level defense-in-depth on decideReview, mailSnapshot, executeMail
    const repo = new MistRepository({} as any, {} as any, {} as any);
    const agentActor = makeActor(['orders:approve', 'emails:write'], { actorKind: 'agent' });
    await expect(repo.decideReview(agentActor, WS_ID, 'order:o1', {
      requestId: 'req-12345678', expectedRevision: 1, decision: 'rejected', note: 'no',
    })).rejects.toMatchObject({ code: 'FORBIDDEN', status: 403 });
    const agentWithForgedLease = { ...agentActor, mailSyncLease: { id: 'fake-lease' } as any };
    await expect(repo.mailSnapshot(agentActor, WS_ID)).rejects.toMatchObject({ code: 'FORBIDDEN', status: 403 });
    await expect(repo.mailSnapshot(agentWithForgedLease, WS_ID)).rejects.toMatchObject({ code: 'FORBIDDEN', status: 403 });
    await expect(repo.executeMail(agentActor, WS_ID, { type: 'email.draft.save', payload: {} })).rejects.toMatchObject({ code: 'FORBIDDEN', status: 403 });
    await expect(repo.executeMail(agentWithForgedLease, WS_ID, { type: 'email.draft.save', payload: {} })).rejects.toMatchObject({ code: 'FORBIDDEN', status: 403 });
    await expect(repo.claimMailSync(agentActor, WS_ID, 'acc-1')).rejects.toMatchObject({ code: 'FORBIDDEN', status: 403 });
    await expect(repo.claimMailState(agentActor, { id: 'ms-1', workspaceId: WS_ID } as any)).rejects.toMatchObject({ code: 'FORBIDDEN', status: 403 });
    await expect(repo.invalidateMailReceiving(agentActor, WS_ID, 'acc-1')).rejects.toMatchObject({ code: 'FORBIDDEN', status: 403 });
  });

  it('CM2-03: Platform settings & route writes re-verify tokenValidAfter & single-device revocation inside locked tx -> 401 with 0 DB writes', async () => {
    const auth = createAuthService();
    const token = auth.signToken({
      userId: 'plat-1', displayName: 'PlatAdmin', roles: ['owner'], permissions: ['*'],
      departmentIds: [], platformOnly: true, credentialIssuedAt: 1_700_000_000, sessionId: 'sess-cm2-1',
    } as any);

    // 1. Pre-tx auth passes (metadata clean), inside tx metadata.tokenValidAfter is bumped -> 401, 0 writes
    const systemConfigUpsert = vi.fn();
    const staffCreate = vi.fn();
    const auditCreate = vi.fn();
    let findCount = 0;
    const prisma: any = {
      userAccount: {
        findUnique: vi.fn(async () => {
          findCount += 1;
          return {
            id: 'plat-1', platformRole: 'platform_admin', status: 'active', deletedAt: null,
            metadata: findCount === 1 ? {} : { sessionsRevokedAt: new Date(Date.now() + 60_000).toISOString() },
            companyMembers: [], roles: [],
          };
        }),
        findFirst: vi.fn(async () => null),
        create: staffCreate,
      },
      authSessionRevocation: { findUnique: vi.fn(async () => null) },
      systemConfig: { findUnique: vi.fn(async () => ({ id: 'platform::company-defaults', value: { plan: 'standard', seatLimit: null }, version: 1 })), upsert: systemConfigUpsert },
      auditLog: { create: auditCreate },
      $executeRaw: vi.fn(async () => 1),
      $transaction: vi.fn(async (fn: any) => fn(prisma)),
    };
    const app = express();
    app.use(express.json());
    app.use('/api/platform', createPlatformRouter({ prisma }));

    const rPatch = await request(app)
      .patch('/api/platform/settings')
      .set('Authorization', `Bearer ${token}`)
      .send({ plan: 'pro', seatLimit: 50, version: 1 });
    expect(rPatch.status).toBe(401);
    expect(rPatch.body.error).toBe('SESSION_REVOKED');
    expect(systemConfigUpsert).not.toHaveBeenCalled();
    expect(auditCreate).not.toHaveBeenCalled();

    // 2. Single-device revocation appears inside tx on POST /staff -> 401, 0 writes
    findCount = 0;
    let revCheck = 0;
    prisma.userAccount.findUnique = vi.fn(async () => ({
      id: 'plat-1', platformRole: 'platform_admin', status: 'active', deletedAt: null,
      metadata: {}, companyMembers: [], roles: [],
    }));
    prisma.authSessionRevocation.findUnique = vi.fn(async () => (++revCheck === 1 ? null : { id: 'rev-1', expiresAt: new Date(Date.now() + 60_000) }));
    const rStaff = await request(app)
      .post('/api/platform/staff')
      .set('Authorization', `Bearer ${token}`)
      .send({ email: 'newplat@example.test', displayName: 'New Plat' });
    expect(rStaff.status).toBe(401);
    expect(rStaff.body.error).toBe('SESSION_REVOKED');
    expect(staffCreate).not.toHaveBeenCalled();

    // 3. Direct companySettings.update with sessionId (no rawToken) still rejects revoked single-device session
    const csPrisma: any = {
      company: { findUnique: vi.fn(async () => ({ id: COMPANY_ID, name: 'Test', status: 'active', settings: {} })), update: vi.fn() },
      mistWorkspace: { findMany: vi.fn(async () => []) },
      userAccount: { findUnique: vi.fn(async () => ({ id: 'plat-1', platformRole: 'platform_admin', status: 'active', deletedAt: null, metadata: {}, companyMembers: [], roles: [] })) },
      authSessionRevocation: { findUnique: vi.fn(async () => ({ id: 'rev-cs', expiresAt: new Date(Date.now() + 60_000) })) },
      auditLog: { create: vi.fn() },
      $executeRaw: vi.fn(async () => 1),
      $transaction: vi.fn(async (fn: any) => fn(csPrisma)),
    };
    const cs = createPlatformCompanySettings(csPrisma);
    await expect(cs.update(
      { userId: 'plat-1', roles: [], permissions: ['*'], departmentIds: [], sessionId: 'sess-cm2-direct' } as any,
      COMPANY_ID,
      { requestId: 'req-cm2-direct-01', expectedRevision: 0, patch: { workspaceName: 'New Co Name' } },
    )).rejects.toMatchObject({ code: 'SESSION_REVOKED', status: 401 });
    expect(csPrisma.company.update).not.toHaveBeenCalled();
  });

  it('CM2-04: letterOfCredits PDF originals and customer names are gated across filePrivacy, access, and agentRead', () => {
    const s = makeState();
    s.files = [{ id: 'f-lc-1', name: 'NordicSilk-AB-LC-001.pdf', size: 100, mimeType: 'application/pdf', storageKey: 'lc1', createdAt: '2026-06-10T00:00:00Z' } as any];
    (s as any).letterOfCredits = [{
      id: 'lc-1', code: 'LC-01', lcNo: 'LC-NO-1', customerId: 'c-secret', customer: 'NordicSilk AB',
      orderIds: [], issuingBank: 'SEB', advisingBank: 'BOC', confirmed: false, availableBy: 'sight',
      currency: 'USD', amount: 1000, tolerancePct: 0, issueDate: '2026-06-01', latestShipmentDate: '2026-07-01',
      expiryDate: '2026-07-20', expiryPlace: 'China', presentationDays: 21, partialShipment: false, transhipment: false,
      documentsRequired: '', note: '', fileIds: ['f-lc-1'], amendments: [], presentations: [], createdAt: '2026-06-01T00:00:00Z', actor: '单证',
    }];
    (s as any).partialLettersOfCredit = [{
      id: 'lc-part', code: 'LC-02', lcNo: 'LC-NO-2', customerId: 'c-secret', customer: 'NordicSilk AB', orderIds: [],
    }];

    expect(letterOfCreditFileIds(s).has('f-lc-1')).toBe(true);
    expect(sensitiveOriginalFileIds(s).has('f-lc-1')).toBe(true);

    const agentCustoms = makeActor(['customs:read', 'relations:read'], { actorKind: 'agent' });
    const humanNoCustoms = makeActor(['orders:read', 'relations:read']);
    const humanCustomsNoRel = makeActor(['customs:read']);
    const humanCustomsWithRel = makeActor(['customs:read', 'relations:read']);

    expect(restrictedSensitiveFiles(s, agentCustoms).has('f-lc-1')).toBe(true);
    expect(restrictedSensitiveFiles(s, humanNoCustoms).has('f-lc-1')).toBe(true);
    expect(restrictedSensitiveFiles(s, humanCustomsNoRel).has('f-lc-1')).toBe(true);
    expect(restrictedSensitiveFiles(s, humanCustomsWithRel).has('f-lc-1')).toBe(false);

    const emptyFactory = () => createMistState({ id: () => 'e', now: '2026-06-15T00:00:00Z', actorName: 'e' }, 'empty');
    const projAgent = projectState(s, agentCustoms, emptyFactory);
    expect(projAgent.state.letterOfCredits?.[0]?.fileIds).toEqual([]);

    const projNoRel = projectState(s, humanCustomsNoRel, emptyFactory);
    expect(projNoRel.state.letterOfCredits?.[0]?.customer).toBe('已隐藏');
    expect((projNoRel.state as any).partialLettersOfCredit?.[0]?.customer).toBe('已隐藏');
    expect(projNoRel.state.letterOfCredits?.[0]?.fileIds).toEqual([]);
    expect(projNoRel.state.files.find(f => f.id === 'f-lc-1')).toBeUndefined();

    const agentLcGet = agentGet(s, agentCustoms, 'letter_of_credit', 'lc-1');
    expect((agentLcGet.data as any).fileIds).toEqual([]);
    const noRelLcGet = agentGet(s, humanCustomsNoRel, 'letter_of_credit', 'lc-1');
    expect((noRelLcGet.data as any).customer).toBe('已隐藏');
  });

  it('CM2-05: fulfillment.customs broker/note/evidence/amendments redact under !suppliers:read without breaking PR-2026-088, and pending_review filters restricted fileIds', () => {
    const s = makeState();
    s.files = [{ id: 'f-bill-1', name: 'vat.pdf', size: 10, mimeType: 'application/pdf', storageKey: 'b1', createdAt: '2026-06-10T00:00:00Z' } as any];
    s.fulfillment.customs = [{
      id: 'cus-1', code: 'CUS-01', shipmentId: 'sh-1', status: 'submitted', broker: '恒达报关行',
      hsCode: '6201110000', origin: '中国', tradeMode: '一般贸易', declarationNo: 'DEC-1', declaredAt: '2026-06-10', clearedAt: '',
      evidence: '由 恒达报关行 与 盛泽精纺厂 核验 PR-2026-088',
      note: 'ShengzeMill 备注 PR 审批 PR-2026-088',
      amendments: [{ kind: 'amend', reason: '恒达报关行 更正毛重', at: '2026-06-11T00:00:00Z', actor: '单证' }],
      fileIds: [],
    } as any];
    s.payables = {
      bills: [{ id: 'bill-1', code: 'AP-1', supplierId: 's-ok', supplier: '盛泽精纺厂', invoiceType: 'vat-special', taxAmount: 130, fileIds: ['f-bill-1'] } as any],
      requests: [{
        id: 'req-1', code: 'PR-2026-088', supplierId: 's-ok', supplier: '盛泽精纺厂', purpose: '货款', currency: 'CNY', amount: 1000,
        state: 'pending', requesterId: 'u-other', reviewerIds: ['u-cm2'], submittedAt: '2026-06-12T00:00:00Z', fileIds: ['f-bill-1'], approvals: [], snapshot: [],
      } as any],
      payments: [], settlements: [], plans: [], deductions: [],
    } as any;

    const noSupActor = makeActor(['customs:read', 'orders:read', 'finance:payment_request:approve']);
    const proj = projectState(s, noSupActor, () => createMistState({ id: () => 'e', now: '2026-06-15T00:00:00Z', actorName: 'e' }, 'empty'));
    const cus = proj.state.fulfillment.customs[0];
    expect(cus.broker).toBe('已隐藏');
    expect(cus.evidence).not.toContain('恒达报关行');
    expect(cus.evidence).not.toContain('盛泽精纺厂');
    expect(cus.evidence).toContain('PR-2026-088');
    expect(cus.note).not.toContain('ShengzeMill');
    expect(cus.note).toContain('PR-2026-088');
    expect(cus.amendments?.[0]?.reason).not.toContain('恒达报关行');

    // agentQuery search oracle suppressed for broker
    const oracleHit = agentQuery(s, noSupActor, { type: 'customs', q: '恒达报关行' });
    expect(oracleHit.results).toHaveLength(0);
    const cusGet = agentGet(s, noSupActor, 'customs', 'cus-1');
    expect((cusGet.data as any).broker).toBe('已隐藏');
    expect((cusGet.data as any).note).toContain('PR-2026-088');

    // pending_review omits restricted tax/bill fileIds for agent actor, while preserving normal review attachments on already-projected state (Part A #A5)
    s.files.push({ id: 'f-order-ok', name: 'po-spec.pdf', size: 222, mimeType: 'application/pdf', storageKey: 'ord-ok', sha256: 'a'.repeat(64), createdAt: '2026-06-10T00:00:00Z' } as any);
    s.payables.requests.push({
      id: 'req-ok', code: 'PR-2026-089', supplierId: 's-ok', supplier: '盛泽精纺厂', purpose: '普通附件申请', currency: 'CNY', amount: 200,
      state: 'pending', requesterId: 'u-other', reviewerIds: ['u-cm2'], submittedAt: '2026-06-12T00:00:00Z', fileIds: ['f-order-ok'], approvals: [], snapshot: [],
    } as any);
    const agentReviewer = makeActor(['orders:read', 'finance:payment_request:approve'], { actorKind: 'agent' });
    const revRes = agentQuery(s, agentReviewer, { type: 'pending_review' });
    expect(revRes.results.some((r: any) => r.id === 'payment:req-1')).toBe(true);
    const req1Get = agentGet(s, agentReviewer, 'pending_review', 'payment:req-1');
    expect((req1Get.data as any).fileIds ?? []).not.toContain('f-bill-1');

    const humanReconcileNoTax = makeActor(['orders:read', 'invoices:read', 'vouchers:read', 'invoices:reconcile', 'finance:payment_request:approve']);
    const projectedForReconcile = projectState(s, humanReconcileNoTax, () => createMistState({ id: () => 'e', now: '2026-06-15T00:00:00Z', actorName: 'e' }, 'empty')).state;
    expect(projectedForReconcile.payables?.bills?.[0]?.fileIds).toEqual([]);
    const reqOkGet = agentGet(projectedForReconcile, humanReconcileNoTax, 'pending_review', 'payment:req-ok');
    expect((reqOkGet.data as any).fileIds).toContain('f-order-ok');
    const projReq1Get = agentGet(projectedForReconcile, humanReconcileNoTax, 'pending_review', 'payment:req-1');
    expect((projReq1Get.data as any).fileIds ?? []).not.toContain('f-bill-1');
  });

  it('CM2-06: dailyBrief redacts mixed-case counterparties, preserves PR-2026-088 / SO-2026-001, includes brokers/factories/warehouses, and hides shared-mail raw sender', () => {
    const s = makeState();
    s.fulfillment.customs = [{ id: 'cus-1', code: 'CUS-1', shipmentId: 'sh-1', status: 'draft', broker: 'ApexBrokerCo', hsCode: '', origin: '', tradeMode: '', declarationNo: '', declaredAt: '', clearedAt: '', evidence: '', note: '', fileIds: [] } as any];
    s.fulfillment.warehouses = [{ id: 'wh-sup', name: 'OuterMillDepot', custodian: 'supplier', supplierId: 's-ok', active: true } as any];
    s.tasks = [{
      id: 't-1', title: '核对 nordicsilk ab 与 apexbrokerco 及 outermilldepot 的 PR-2026-088 / SO-2026-001',
      due: '2026-06-10', done: false, kind: 'personal', assigneeIds: ['u-cm2'],
    } as any];
    s.email.accounts = [{ id: 'acc-shared', displayName: '公共邮箱', address: 'sales@company.test', kind: 'shared', aliases: [], failedFolders: [] } as any];
    s.email.messages = [{
      id: 'em-unread', accountId: 'acc-shared', folder: 'inbox', read: false, subject: '',
      from: { name: 'Secret Buyer', address: 'vip@nordicsilk.example' }, to: [], cc: [], body: '', at: '2026-06-14T00:00:00Z',
      links: [], attachments: [], followUpTaskIds: [], submissions: [], category: { label: '', source: 'none' },
    } as any];

    const limitedActor = makeActor(['orders:read', 'emails:read']);
    const wsEnv = { id: WS_ID, ownerId: 'u-cm2', name: 'Test', revision: 1, state: s, access: { role: 'owner' as const, hidden: [] } } as any;
    const brief = buildDailyBriefFacts(wsEnv, limitedActor, '2026-06-15', 'zh-CN');
    const serialized = JSON.stringify(brief);
    expect(serialized).not.toMatch(/nordicsilk/i);
    expect(serialized).not.toMatch(/apexbrokerco/i);
    expect(serialized).not.toMatch(/outermilldepot/i);
    expect(serialized).not.toContain('vip@nordicsilk.example');
    expect(serialized).toContain('PR-2026-088');
    expect(serialized).toContain('SO-2026-001');
  });

  it('CM2-07: assistant suppresses stock supplier-warehouse oracle and redacts risk/purchase/payment supplier text under !suppliers:read', async () => {
    const s = makeState();
    s.fulfillment.warehouses = [{ id: 'wh-sup', name: '盛泽外协成品仓', custodian: 'supplier', supplierId: 's-ok', active: true } as any];
    s.fulfillment.stock = [{
      id: 'st-1', batchNumber: 'LOT-01', name: '精纺羊毛呢', warehouseId: 'wh-sup', location: '盛泽外协成品仓 · A01',
      available: 100, unit: '米', positions: [{ location: 'A01', available: 100 }],
    } as any];
    s.fulfillment.purchases = [{
      id: 'po-1', code: 'CG-01', supplierId: 's-ok', supplier: '盛泽精纺厂', description: '向 盛泽精纺厂 采购双面呢',
      quantity: 100, unit: '米', price: 50, currency: 'CNY', due: '2026-07-01', received: 0, state: 'approved',
    } as any];
    s.payables = {
      bills: [], payments: [], settlements: [], plans: [], deductions: [],
      requests: [{
        id: 'pr-1', code: 'PAYREQ-01', supplierId: 's-ok', supplier: '盛泽精纺厂', purpose: '支付 盛泽精纺厂 定金',
        currency: 'CNY', amount: 500, state: 'pending', submittedAt: '2026-06-14T00:00:00Z',
      } as any],
    } as any;
    s.platform.risks = [{
      id: 'rk-1', title: '订单 SO-01 交期延误（盛泽精纺厂 染缸故障）', state: 'Open', level: 'High',
      basis: '盛泽精纺厂 反馈推迟一周', resolution: '联系 盛泽精纺厂 加班',
    } as any];

    const noSupActor = makeActor(['ai:chat', 'inventory:read', 'procurement:read', 'risk:read', 'invoices:read', 'vouchers:read', 'orders:read']);
    const complete = vi.fn(async (_input: any) => 'ok');
    const deps: MistAssistantDependencies = {
      providers: () => [{ id: 'primary', baseUrl: 'https://model.invalid/v1', apiKey: 'test-key', model: 'test-model' }],
      complete,
    };
    const env = { id: WS_ID, ownerId: 'u-cm2', name: 'Test', revision: 1, state: s, access: { role: 'owner' as const, hidden: [] } } as any;

    // Pure supplier-warehouse name query must NOT trigger stock:st-1 oracle
    const rStockOracle = await runMistAssistant({ workspace: env, actor: noSupActor, body: { message: '盛泽外协成品仓' } }, deps);
    expect(rStockOracle.sources.some(src => src.id === 'stock:st-1')).toBe(false);

    // Even when domain fallback selects stock:st-1, warehouse name is redacted from model prompt
    complete.mockClear();
    await runMistAssistant({ workspace: env, actor: noSupActor, body: { message: '盛泽外协成品仓 有什么库存？' } }, deps);
    const stockFallbackPrompt = String(complete.mock.calls[0]?.[0]?.messages?.[0]?.content ?? '');
    expect(stockFallbackPrompt).not.toContain('盛泽外协成品仓');

    const rRisk = await runMistAssistant({ workspace: env, actor: noSupActor, body: { message: '盛泽精纺厂 染缸故障' } }, deps);
    expect(rRisk.sources.some(src => src.id === 'risks:rk-1')).toBe(false);

    complete.mockClear();
    await runMistAssistant({
      workspace: env,
      actor: noSupActor,
      body: { message: '核对采购付款与风险', sourceIds: ['purchases:po-1', 'paymentRequests:pr-1', 'risks:rk-1'] },
    }, deps);
    const sentPrompt = String(complete.mock.calls[0]?.[0]?.messages?.[0]?.content ?? '');
    expect(sentPrompt).not.toContain('盛泽精纺厂');
    expect(sentPrompt).not.toContain('盛泽外协成品仓');
  });

  it('CM2-08: permissionService adds deterministic orderBy + bounded take and fails closed on overflow across all 6 findMany queries', async () => {
    const tooManyOverrides = Array.from({ length: 501 }, (_, i) => ({ scope: `s:${i}` }));
    const overrideFindMany = vi.fn(async () => tooManyOverrides);
    await expect(loadEffectivePermissionScopes({
      userPermissionOverrides: { findMany: overrideFindMany } as any,
    }, 'u-1', [], COMPANY_ID)).rejects.toMatchObject({ code: 'AUTHORIZATION_UNAVAILABLE' });
    expect(overrideFindMany).toHaveBeenCalledWith(expect.objectContaining({ orderBy: { id: 'asc' }, take: 501 }));

    const tooManyDepts = Array.from({ length: 501 }, (_, i) => ({ id: `d-${i}`, metadata: null }));
    const deptFindMany = vi.fn(async () => tooManyDepts);
    await expect(loadEffectivePermissionScopes({
      userPermissionOverrides: { findMany: vi.fn(async () => []) } as any,
      department: { findMany: deptFindMany } as any,
    }, 'u-1', [], COMPANY_ID)).rejects.toMatchObject({ code: 'AUTHORIZATION_UNAVAILABLE' });
    expect(deptFindMany).toHaveBeenCalledWith(expect.objectContaining({ orderBy: { id: 'asc' }, take: 501 }));

    // teamMember overflow fails closed to empty team / [self]
    const teamMemberFindMany = vi.fn(async () => Array.from({ length: 201 }, (_, i) => ({ teamId: `t-${i}`, userId: `u-${i}` })));
    const permSvc = createPermissionService({
      prisma: {
        userAccount: {
          findUnique: vi.fn(async () => ({
            id: 'u-1', primaryDeptId: 'd-root', primaryDepartment: { id: 'd-root', companyId: COMPANY_ID },
            status: 'active', platformRole: null,
            roles: [{ roleId: 'role-sales', departmentId: 'd-root', role: { id: 'role-sales', code: 'role-sales', companyId: COMPANY_ID, permissions: [] } }],
          })),
          findMany: vi.fn(async () => []),
        },
        userPermissionOverrides: { findMany: vi.fn(async () => []) },
        department: { findMany: vi.fn(async () => []) },
        teamMember: { findMany: teamMemberFindMany },
      } as any,
    });
    const resolved = await permSvc.getDataScopeResolver(makeActor(['orders:read'], { userId: 'u-1' }), 'orders');
    expect(resolved.allowedTeamIds ?? []).toEqual([]);
    expect(resolved.allowedUserIds).toEqual(['u-1']);
    expect(teamMemberFindMany).toHaveBeenCalledWith(expect.objectContaining({ orderBy: [{ teamId: 'asc' }, { id: 'asc' }], take: 201 }));
  });

  it('CM2-09: orderMainApprovalService bounds findMany with deterministic orderBy + take and fails closed on overflow', async () => {
    const authFindMany = vi.fn(async () => Array.from({ length: 501 }, (_, i) => ({ userId: `u-${i}` })));
    const prisma: any = {
      orderApprovalAuthority: { findMany: authFindMany, updateMany: vi.fn() },
      userAccount: { findMany: vi.fn(async () => [{ id: 'u-1' }]) },
      company: { count: vi.fn(async () => 1) },
      $transaction: vi.fn(async (fn: any) => fn(prisma)),
    };
    const svc = createOrderMainApprovalService(prisma, { canApprove: async () => true });
    await expect(svc.replaceAuthorityConfig({
      businessLine: 'fabric', userIds: ['u-1'], actorId: 'admin-1', companyId: COMPANY_ID,
    })).rejects.toMatchObject({ code: 'ORDER_APPROVAL_AUTHORITY_OVERFLOW', statusCode: 503 });
    expect(authFindMany).toHaveBeenCalledWith(expect.objectContaining({ orderBy: [{ userId: 'asc' }, { id: 'asc' }], take: 501 }));
  });

  it('CM2-10: fulfillment.stock.transfer blocks paused/archived/held supplier warehouses while allowing company returns, in-transit receive, and active supplier warehouses', () => {
    const s = makeState();
    s.fulfillment.warehouses = [
      { id: 'wh-own', name: '上海自管仓', custodian: 'company', active: true } as any,
      { id: 'wh-sup-ok', name: '精纺厂外协仓', custodian: 'supplier', supplierId: 's-ok', active: true } as any,
      { id: 'wh-sup-paused', name: '暂停印染外协仓', custodian: 'supplier', supplierId: 's-paused', active: true } as any,
      { id: 'wh-sup-arch', name: '归档外协仓', custodian: 'supplier', supplierId: 's-arch', active: true } as any,
      { id: 'wh-sup-held', name: '冻结外协仓', custodian: 'supplier', supplierId: 's-held', active: true } as any,
    ];
    s.fulfillment.stock = [{
      id: 'st-1', code: 'STK-1', name: '精纺羊毛', unit: '米', warehouseId: 'wh-own', location: 'A-01',
      available: 100, locked: 0, positions: [{ location: 'A-01', available: 100 }],
    } as any];
    const ctx: MistContext = { id: () => `id-${Math.random().toString(36).slice(2)}`, now: '2026-06-15T04:00:00Z', actorName: '仓管', actorId: 'u-wh' };

    for (const [whId, pattern] of [
      ['wh-sup-paused', /暂停/],
      ['wh-sup-arch', /已归档/],
      ['wh-sup-held', /冻结/],
    ] as const) {
      expect(() => applyMistCommand(structuredClone(s), {
        type: 'fulfillment.stock.transfer',
        payload: { stockId: 'st-1', quantity: 20, sourceLocation: 'A-01', toWarehouseId: whId, toLocation: 'B-01', carrier: '专车', note: '外发' },
      }, ctx)).toThrow(pattern);
    }

    // Active 3PL service-provider hosted warehouse MUST be allowed (Part A #A9)
    s.market.suppliers.push({ id: 's-3pl', code: 'S-3PL', name: '上海保税物流服务商', type: '服务商', country: '中国', defaultCurrency: 'CNY', status: 'active', contacts: [] } as any);
    s.fulfillment.warehouses.push({ id: 'wh-sup-3pl', name: '保税托管仓', custodian: 'supplier', supplierId: 's-3pl', active: true } as any);
    const after3pl = applyMistCommand(structuredClone(s), {
      type: 'fulfillment.stock.transfer',
      payload: { stockId: 'st-1', quantity: 10, sourceLocation: 'A-01', toWarehouseId: 'wh-sup-3pl', toLocation: 'Z-01', carrier: '专线', note: '入保税仓' },
    }, ctx);
    expect((after3pl.result as { id?: string }).id).toBeTruthy();

    // Active supplier warehouse allowed + in-transit receive allowed even if supplier is later paused + return to company warehouse allowed
    const afterOut = applyMistCommand(structuredClone(s), {
      type: 'fulfillment.stock.transfer',
      payload: { stockId: 'st-1', quantity: 20, sourceLocation: 'A-01', toWarehouseId: 'wh-sup-ok', toLocation: 'S-01', carrier: '专车', note: '外发正常' },
    }, ctx);
    const trfId = (afterOut.result as { id: string }).id;
    // Pause supplier while transfer is in transit -> receive MUST still succeed (exempt)
    afterOut.state.market.suppliers[0].status = 'paused';
    afterOut.state.market.suppliers[0].statusFrom = '2026-06-01';
    const afterRecv = applyMistCommand(afterOut.state, {
      type: 'fulfillment.stock.transfer.receive',
      payload: { id: trfId, note: '到仓点收' },
    }, ctx);
    // Return transfer from paused supplier warehouse back to company warehouse MUST succeed (exempt)
    const afterReturn = applyMistCommand(afterRecv.state, {
      type: 'fulfillment.stock.transfer',
      payload: { stockId: 'st-1', quantity: 20, sourceLocation: '精纺厂外协仓 · S-01', toWarehouseId: 'wh-own', toLocation: 'A-02', carrier: '专车', note: '退回公司仓' },
    }, ctx);
    expect((afterReturn.result as { id?: string }).id).toBeTruthy();
  });
});
