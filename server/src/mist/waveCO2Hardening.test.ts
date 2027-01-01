import express from 'express';
import request from 'supertest';
import { describe, expect, it, vi } from 'vitest';
import { createAuthService, type TokenPayload } from '../auth/service';
import { createAuthRouter } from '../auth/route';
import { currentOrderLineWriteActor } from '../orders/orderLineWriteAccess';
import { loadOrderQueryReadAccess } from '../orders/orderQueryReadAccess';
import { buildDailyBriefFacts, generateAiDailyBrief } from './dailyBrief';
import { runMistAssistant } from './assistant';
import { projectState } from './access';
import { agentGet } from './agentRead';
import { restrictedSensitiveFiles } from './filePrivacy';
import { createTeamShareService } from '../teams/teamShareService';
import { listTeamMemberCandidates, addExistingTeamMember } from '../hr/teamMembershipService';
import { companyHrClient } from '../hr/companyClient';
import { createCompanyEmploymentService } from '../hr/companyEmploymentService';
import { loadIdentitiesByIds } from './agentIdentities';
import { MistRepository } from './repository';
import { runWithCompanyContext } from '../auth/requestCompanyContext';
import { applyMistCommand, createMistState, type MistContext, type MistState } from '../shared/mistWorkspace';

const COMPANY_ID = '00000000-0000-4000-8000-0000000000c2';
const WS_ID = '00000000-0000-4000-8000-0000000000d2';

function makeActor(permissions: string[], extra: Partial<TokenPayload> & { actorKind?: 'agent' } = {}): TokenPayload {
  return {
    ...extra,
    userId: extra.userId ?? 'u-co2',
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
  const ctx: MistContext = { id: () => `co2-${++seq}`, now: '2026-06-15T04:00:00Z', actorName: '测试员', actorId: 'u-co2' };
  const s = createMistState(ctx, 'empty');
  s.customers = [
    { id: 'c-1', code: 'C-1', name: 'NordicSilk AB', country: 'Sweden', city: 'Stockholm', currency: 'USD', creditLimit: 0, status: 'active' } as any,
  ];
  s.market.suppliers = [
    { id: 's-ok', code: 'S-OK', name: '盛泽精纺厂', type: '面料厂', country: '中国', defaultCurrency: 'CNY', status: 'active', contacts: [] } as any,
    { id: 's-3pl', code: 'S-3PL', name: '华东三方仓储', type: '服务商', country: '中国', defaultCurrency: 'CNY', status: 'active', contacts: [] } as any,
    { id: 's-paused', code: 'S-PAU', name: '暂停印染厂', type: '印染厂', country: '中国', defaultCurrency: 'CNY', status: 'paused', statusFrom: '2026-05-01', blockReason: '整改中', contacts: [] } as any,
    { id: 's-arch', code: 'S-ARC', name: '归档外协厂', type: '面料厂', country: '中国', defaultCurrency: 'CNY', status: 'active', contacts: [] } as any,
    { id: 's-held', code: 'S-HLD', name: '冻结外协厂', type: '面料厂', country: '中国', defaultCurrency: 'CNY', status: 'active', contacts: [] } as any,
  ];
  s.market.relations = [
    { id: 'rel-c1', name: 'NordicSilk AB', category: 'Customer', customerId: 'c-1', supplierId: '', status: 'active', aliases: [] } as any,
    { id: 'rel-s-ok', name: '盛泽精纺厂', category: 'Supplier', customerId: '', supplierId: 's-ok', status: 'active', aliases: [] } as any,
    { id: 'rel-s-3pl', name: '华东三方仓储', category: 'Supplier', customerId: '', supplierId: 's-3pl', status: 'active', aliases: [] } as any,
    { id: 'rel-s-arch', name: '归档外协厂', category: 'Supplier', customerId: '', supplierId: 's-arch', status: 'archived', aliases: [] } as any,
    { id: 'rel-s-held', name: '冻结外协厂', category: 'Supplier', customerId: '', supplierId: 's-held', status: 'active', hold: { reason: '合规冻结', at: '2026-06-01T00:00:00Z', actor: '主管' }, aliases: [] } as any,
  ];
  return s;
}

describe('Wave CO2 Backend 0-DDL Hardening (CO2-01..CO2-10)', () => {
  it('CO2-01: GET /auth/me blocks agent JWTs (403) and revoked single-device sessions (401); change-password & change-email pre-check single-device revocation before bcrypt/code', async () => {
    const auth = createAuthService();
    const agentTok = auth.signToken({
      userId: 'u-1', displayName: 'Agent', roles: ['staff'], permissions: ['orders:read'], departmentIds: [], companyId: COMPANY_ID, actorKind: 'agent',
    } as any);
    const revokedTok = auth.signToken({
      userId: 'u-1', displayName: 'Human', roles: ['staff'], permissions: ['orders:read'], departmentIds: [], companyId: COMPANY_ID, sessionId: 'sess-revoked',
    } as any);
    const verifySpy = vi.spyOn(auth, 'verifyPassword');
    const makeApp = (opts: { revoked?: boolean; revErr?: boolean }) => {
      const prisma: any = {
        userAccount: {
          findUnique: vi.fn(async () => ({
            id: 'u-1', username: 'u1', displayName: 'Human', email: 'u1@example.test', passwordHash: '$2a$04$fakehashvaluefakehashvaluefakeha',
            status: 'active', deletedAt: null, forceChangePassword: false, metadata: {}, primaryDeptId: null, roles: [],
          })),
        },
        authSessionRevocation: {
          findUnique: vi.fn(async () => {
            if (opts.revErr) throw new Error('db down');
            return opts.revoked ? { expiresAt: new Date(Date.now() + 3600_000) } : null;
          }),
        },
        company: { findUnique: vi.fn(async () => ({ id: COMPANY_ID, name: 'Co', slug: 'co', status: 'active' })) },
      };
      const app = express();
      app.use(express.json());
      app.use('/auth', createAuthRouter({ prisma, authService: auth, passwordVerifyRateLimit: false }));
      return app;
    };

    const appNormal = makeApp({ revoked: false });
    expect((await request(appNormal).get('/auth/me').set('Authorization', `Bearer ${agentTok}`)).status).toBe(403);

    const appRevoked = makeApp({ revoked: true });
    expect((await request(appRevoked).get('/auth/me').set('Authorization', `Bearer ${revokedTok}`)).status).toBe(401);
    const pwdRes = await request(appRevoked)
      .post('/auth/change-password')
      .set('Authorization', `Bearer ${revokedTok}`)
      .send({ currentPassword: 'OldPassword1!', newPassword: 'NewPassword2!' });
    expect(pwdRes.status).toBe(401);
    const emailRes = await request(appRevoked)
      .post('/auth/change-email')
      .set('Authorization', `Bearer ${revokedTok}`)
      .send({ currentPassword: 'OldPassword1!', newEmail: 'new@example.test', code: '123456' });
    expect(emailRes.status).toBe(401);
    expect(verifySpy).not.toHaveBeenCalled();

    const appErr = makeApp({ revErr: true });
    expect((await request(appErr).get('/auth/me').set('Authorization', `Bearer ${revokedTok}`)).status).toBe(503);
    verifySpy.mockRestore();
  });

  it('CO2-02: orderLineWriteAccess & orderQueryReadAccess enforce global and single-device revocation while keeping internal probes compatible', async () => {
    const makeTx = (opts: { revokedRow?: any; revErr?: boolean; metadata?: any }): any => {
      const deptObj = { id: 'd-1', companyId: COMPANY_ID, parentId: 'd-root', status: 'active', name: '面料业务部', metadata: { businessAttributes: ['fabric_business'] } };
      const userObj = {
        id: 'u-ord', displayName: '业务员', status: 'active', deletedAt: null, primaryDeptId: 'd-1',
        primaryDepartment: deptObj,
        metadata: opts.metadata ?? {},
        roles: [{
          roleId: 'r-1',
          departmentId: 'd-1',
          department: deptObj,
          role: {
            id: 'r-1',
            name: 'sales',
            companyId: COMPANY_ID,
            permissions: [
              { permission: { code: 'orders:read', scope: 'orders:read' } },
              { permission: { code: 'orders:write', scope: 'orders:write' } },
            ],
          },
        }],
      };
      return {
        company: { findUnique: vi.fn(async () => ({ id: COMPANY_ID, status: 'active' })) },
        companyMember: { findFirst: vi.fn(async () => ({ companyId: COMPANY_ID, status: 'active', company: { id: COMPANY_ID, status: 'active' } })) },
        employeeProfile: { findMany: vi.fn(async () => [{ employmentStatus: 'Regular' }]) },
        userAccount: { findFirst: vi.fn(async () => userObj), findUnique: vi.fn(async () => userObj) },
        userPermissionOverride: { findMany: vi.fn(async () => []) },
        userPermissionOverrides: { findMany: vi.fn(async () => []) },
        userPermission: { findMany: vi.fn(async () => []) },
        teamMember: { findMany: vi.fn(async () => []) },
        authSessionRevocation: {
          findUnique: vi.fn(async () => {
            if (opts.revErr) throw new Error('rev db down');
            return opts.revokedRow ?? null;
          }),
        },
      };
    };

    const revokedGlobalActor = makeActor(['orders:write', 'orders:read'], {
      userId: 'u-ord',
      credentialIssuedAt: Math.floor(new Date('2026-06-15T04:00:00Z').getTime() / 1000),
    });
    const revokedSingleActor = makeActor(['orders:write', 'orders:read'], {
      userId: 'u-ord',
      sessionId: 'sess-rev-ord',
    });

    await expect(
      currentOrderLineWriteActor(makeTx({ metadata: { sessionsRevokedAt: '2026-06-15T05:00:00Z' } }), revokedGlobalActor, 'update'),
    ).rejects.toMatchObject({ code: 'SESSION_REVOKED', statusCode: 401 });

    await expect(
      currentOrderLineWriteActor(makeTx({ revokedRow: { expiresAt: new Date(Date.now() + 3600_000) } }), revokedSingleActor, 'update'),
    ).rejects.toMatchObject({ code: 'SESSION_REVOKED', statusCode: 401 });

    await expect(
      currentOrderLineWriteActor(makeTx({ revErr: true }), revokedSingleActor, 'update'),
    ).rejects.toMatchObject({ code: 'AUTHORIZATION_UNAVAILABLE', statusCode: 503 });

    await expect(
      loadOrderQueryReadAccess(makeTx({ revokedRow: { expiresAt: new Date(Date.now() + 3600_000) } }), { actor: revokedSingleActor }),
    ).rejects.toMatchObject({ code: 'SESSION_REVOKED', statusCode: 401 });

    // Internal probe without iat/credentialVersion/sessionId stays allowed
    const probeActor = makeActor(['orders:write', 'orders:read'], { userId: 'u-ord' });
    const loaded = await currentOrderLineWriteActor(makeTx({ metadata: { sessionsRevokedAt: '2026-06-15T05:00:00Z' } }), probeActor, 'update');
    expect(loaded.userId).toBe('u-ord');
  });

  it('CO2-03: dailyBrief redacts profit/cost/tax/shared-mail secrets in both rule facts and AI output fallback', async () => {
    const state = makeState();
    state.platform = {
      ...(state.platform as any),
      risks: [{
        id: 'r-1', code: 'RSK-1', level: 'critical', state: 'Open',
        title: '毛利率 18.5% 偏低，核价标准 28元/米，应退税额 9800 元，联系暂停印染厂与隐身面料商',
        basis: '采购成本 USD 9.5/m',
      }],
    };
    (state as any).fabrics = [{ id: 'fab-1', supplier: '隐身面料商' }];
    state.email = {
      accounts: [{ id: 'acc-shared', kind: 'shared', address: 'sales@co.test' } as any],
      messages: [{
        id: 'm-1', accountId: 'acc-shared', folder: 'inbox', read: false,
        from: { name: 'NordicSilk AB', address: 'buyer@nordicsilk.test' },
        subject: '关于银行账号 6222021234567890123 与毛利率 21.5% 核算说明',
        body: '正文', at: '2026-06-15T03:00:00Z', links: [],
      } as any],
      templates: [], drafts: [], deliveries: [],
    } as any;

    const restricted = makeActor(['orders:read', 'risk:read', 'emails:read']);
    const facts = buildDailyBriefFacts({ id: WS_ID, ownerId: restricted.userId, name: 'TestWS', state, revision: 1 } as any, restricted, '2026-06-15', 'zh-CN');
    const factStr = JSON.stringify(facts.facts);
    expect(factStr).not.toContain('18.5%');
    expect(factStr).not.toContain('21.5%');
    expect(factStr).not.toContain('6222021234567890123');
    expect(factStr).not.toContain('隐身面料商');
    expect(factStr).not.toContain('9800');

    // B-1: actor with cost+pricing+procurement scopes but lacking ONLY sensitive:tax_base still has '应退税额 9800 元' masked while keeping legitimate amount prose intact
    const noTaxOnly = makeActor(['orders:read', 'risk:read', 'pricing:read', 'sensitive:cost', 'procurement:write']);
    const taxOnlyFacts = buildDailyBriefFacts({ id: WS_ID, ownerId: noTaxOnly.userId, name: 'TestWS', state, revision: 1 } as any, noTaxOnly, '2026-06-15', 'zh-CN');
    expect(JSON.stringify(taxOnlyFacts.facts)).not.toContain('9800');
    expect(JSON.stringify(taxOnlyFacts.facts)).not.toContain('6222021234567890123');

    // AI brief output post-parse fallback redacts leaked sensitive values
    const aiBrief = await generateAiDailyBrief(facts, {
      providers: () => [{ id: 'p1', baseUrl: 'https://model.invalid/v1', apiKey: 'test-key', model: 'test-model' }],
      complete: async () => JSON.stringify({
        headline: '今日关注：隐身面料商毛利率 18.5% 风险',
        items: [{ strong: '隐身面料商', text: '应退税额 9800 元需核查', urgency: 'high', ref: 'R1' }],
        followUp: '确认毛利率 21.5%',
      }),
    });
    expect(aiBrief).toBeTruthy();
    const aiStr = JSON.stringify(aiBrief);
    expect(aiStr).not.toContain('隐身面料商');
    expect(aiStr).not.toContain('18.5%');
    expect(aiStr).not.toContain('21.5%');
    expect(aiStr).not.toContain('9800');
  });

  it('CO2-04: assistant redacts risk/claim/quotation/development/stock-owner/shared-email in LLM prompt context and matchKeys', async () => {
    const state = makeState();
    state.orders = [{ id: 'o-1', code: 'SO-2026-01', customerId: 'c-1', customer: 'NordicSilk AB', type: 'fabric', state: 'In Production', currency: 'USD', amount: 1000, due: '2026-07-01', progress: 20, owner: '测试员' } as any];
    state.platform = {
      ...(state.platform as any),
      risks: [{ id: 'r-1', orderId: 'o-1', state: 'Open', level: 'warning', title: 'NordicSilk AB 毛利率 16.5% · 盛泽精纺厂', basis: '成本 22元/米', resolution: '找盛泽精纺厂降价' }],
      claims: [{ id: 'cl-1', code: 'CLM-01', orderId: 'o-1', state: 'Open', problem: 'NordicSilk AB 投诉盛泽精纺厂毛利率 16.5%', dispositions: [], createdAt: '2026-06-10T00:00:00Z' }],
    };
    state.market.quotations = [{
      id: 'q-1', code: 'QT-01', customerId: 'c-1', status: 'Sent', currency: 'USD', total: 1000, validUntil: '2026-09-01', revision: 1,
      paymentTerms: 'NordicSilk AB 毛利率 16.5%', deliveryTerms: 'FOB 盛泽精纺厂', lines: [],
    } as any];
    state.devs = [{ id: 'd-1', code: 'DEV-01', name: 'NordicSilk AB 盛泽精纺厂专研', customer: 'NordicSilk AB', state: 'Active', stage: 1, due: '2026-07-01', owner: '测试员' } as any];
    state.fulfillment.stock = [{
      id: 'st-1', orderId: 'o-1', name: '退回成品', batchNumber: 'B-01', quantity: 10, available: 10, unit: '件',
      location: 'A1', ownership: 'Transferred', ownerCustomerId: 'c-1', owner: 'NordicSilk AB',
    } as any];
    state.email = {
      accounts: [{ id: 'acc-sh', kind: 'shared', address: 'team@co.test' } as any],
      messages: [{
        id: 'm-1', accountId: 'acc-sh', folder: 'inbox', read: false,
        from: { name: 'NordicSilk AB', address: 'buyer@nordicsilk.test' },
        subject: 'SO-2026-01 银行账号 6222029876543210123 毛利率 16.5%',
        body: '盛泽精纺厂 报价单银行账号 6222029876543210123',
        at: '2026-06-12T00:00:00Z', links: [{ kind: 'order', id: 'o-1' }],
      } as any],
      templates: [], drafts: [], deliveries: [],
    } as any;

    let capturedPrompt = '';
    const restricted = makeActor(['ai:chat', 'orders:read', 'risk:read', 'aftersales:read', 'quotations:read', 'products:read', 'inventory:read', 'emails:read']);
    await runMistAssistant(
      {
        workspace: { id: WS_ID, ownerId: restricted.userId, name: 'TestWS', state, revision: 1 } as any,
        actor: restricted,
        body: {
          message: '请汇总 SO-2026-01、QT-01、DEV-01、CLM-01、B-01 的所有风险、邮件与库存情况',
          sourceIds: [],
        },
      },
      {
        providers: () => [{ id: 'p1', baseUrl: 'https://model.invalid/v1', apiKey: 'test-key', model: 'test-model' }],
        complete: async ({ messages }: any) => {
          capturedPrompt = JSON.stringify(messages);
          return '已核对 SO-2026-01 信息。';
        },
      } as any,
    );
    expect(capturedPrompt).not.toContain('NordicSilk AB');
    expect(capturedPrompt).not.toContain('盛泽精纺厂');
    expect(capturedPrompt).not.toContain('16.5%');
    expect(capturedPrompt).not.toContain('6222029876543210123');
    expect(capturedPrompt).toContain('客户货权');
  });

  it('CO2-05: access.ts & agentRead.ts redact stock owner, credit customer, statements, orders, invoices, shipments, shipping_plans under !relations:read and payable_reversal under !suppliers:read', () => {
    const state = makeState();
    state.orders = [{ id: 'o-1', code: 'SO-1', customerId: 'c-1', customer: 'NordicSilk AB', type: 'fabric', currency: 'USD', status: 'In Production' } as any];
    state.invoices = [{ id: 'inv-1', code: 'CI-1', orderId: 'o-1', customerId: 'c-1', customer: 'NordicSilk AB', currency: 'USD', amount: 100, open: 100 } as any];
    state.fulfillment.shipments = [{ id: 'sh-1', code: 'SHP-1', customerId: 'c-1', customer: 'NordicSilk AB', consignee: 'NordicSilk Warehouse', state: 'preparing', lines: [] } as any];
    state.fulfillment.shippingPlans = [{ id: 'sp-1', code: 'SP-1', customerId: 'c-1', customer: 'NordicSilk AB', consignee: 'NordicSilk Port', state: 'draft', lines: [] } as any];
    state.fulfillment.stock = [{ id: 'st-1', orderId: 'o-1', name: '退货批次', unit: '件', quantity: 5, available: 5, ownership: 'Transferred', ownerCustomerId: 'c-1', owner: 'NordicSilk AB', location: 'R1' } as any];
    state.fulfillment.receivedRecords = [{ id: 'rr-1', stockId: 'st-1', ownerCustomerId: 'c-1', source: { customerId: 'c-1' } } as any];
    state.customerStatements = [{ id: 'cs-1', statementNo: 'CS-1', customerId: 'c-1', customer: 'NordicSilk AB', fileName: 'CS-1-NordicSilk AB.pdf', fileId: 'f-1' } as any];
    state.letterOfCredits = [{ id: 'lc-1', code: 'LC-1', customerId: 'c-1', customer: 'NordicSilk AB', currency: 'USD', amount: 1000, fileIds: [] } as any];
    state.fulfillment.shippingPlans = [{ id: 'sp-1', code: 'SP-1', customerId: 'c-1', customer: 'NordicSilk AB', consignee: 'NordicSilk Port', receiver: 'NordicSilk Receiver', state: 'draft', lines: [] } as any];
    state.orders[0].documents = [{ id: 'od-1', number: 'SC-1', fileName: 'SC-1-NordicSilk AB.pdf', fileId: 'f-od' }] as any;
    state.platform = {
      ...(state.platform as any),
      credits: [{ id: 'cr-1', code: 'CN-1', customerId: 'c-1', customer: 'NordicSilk AB', currency: 'USD', amount: 50, sourceVersions: [], printVersions: [] }],
    };
    state.payables = {
      ...(state.payables as any),
      reversals: [{ id: 'rev-1', code: 'REV-1', supplierId: 's-ok', supplier: '盛泽精纺厂', reason: '冲回盛泽精纺厂付款', note: '盛泽精纺厂退款' }],
    } as any;

    const noRelNoSup = makeActor(['orders:read', 'invoices:read', 'shipments:read', 'inventory:read', 'aftersales:read', 'vouchers:read', 'customs:read']);
    const proj = projectState(state, noRelNoSup, () => makeState()).state;
    expect(proj.fulfillment.stock[0].owner).toBe('客户货权');
    expect((proj.fulfillment.stock[0] as any).ownerCustomerId).toBe('');
    expect((proj.fulfillment.receivedRecords[0] as any).ownerCustomerId).toBe('');
    expect((proj.fulfillment.receivedRecords[0] as any).source?.customerId).toBe('');
    expect((proj.customerStatements[0] as any).customerId).toBe('');
    expect((proj.letterOfCredits[0] as any).customerId).toBe('');
    expect(proj.platform.credits[0].customer).toBe('已隐藏');
    expect(proj.platform.credits[0].customerId).toBe('');

    for (const [type, id] of [['stock', 'st-1'], ['customer_credit', 'cr-1'], ['customer_statement', 'cs-1'], ['letter_of_credit', 'lc-1'], ['order', 'o-1'], ['invoice', 'inv-1'], ['shipment', 'sh-1'], ['shipping_plan', 'sp-1']] as const) {
      const got = agentGet(state, noRelNoSup, type, id);
      expect(JSON.stringify(got.data)).not.toContain('NordicSilk');
      expect((got.data as any)?.customerId || '').toBe('');
    }
    const revGot = agentGet(state, noRelNoSup, 'payable_reversal', 'rev-1');
    expect(JSON.stringify(revGot.data)).not.toContain('盛泽精纺厂');
  });

  it('CO2-06: filePrivacy denies procurement/RFQ documents when actor has procurement:write but lacks suppliers:read', () => {
    const state = makeState();
    state.fulfillment.purchases = [{ id: 'po-1', code: 'PO-1', fileIds: ['f-po'], documents: [{ fileId: 'f-doc', snapshot: { contract: { fileIds: ['f-snap'] } } }] } as any];
    state.rfqs = [{ id: 'rfq-1', quotes: [{ fileIds: ['f-rfq'] }] } as any];

    const noSup = makeActor(['procurement:read', 'procurement:write']);
    const deniedNoSup = restrictedSensitiveFiles(state, noSup);
    expect(deniedNoSup.has('f-po')).toBe(true);
    expect(deniedNoSup.has('f-doc')).toBe(true);
    expect(deniedNoSup.has('f-snap')).toBe(true);
    expect(deniedNoSup.has('f-rfq')).toBe(true);

    const withBoth = makeActor(['procurement:read', 'procurement:write', 'suppliers:read']);
    const deniedWithBoth = restrictedSensitiveFiles(state, withBoth);
    expect(deniedWithBoth.has('f-po')).toBe(false);
    expect(deniedWithBoth.has('f-doc')).toBe(false);
    expect(deniedWithBoth.has('f-rfq')).toBe(false);
  });

  it('CO2-07: teamShareService chunks by 200 with deterministic orderBy and fails closed 503 on overflow without caching partial results', async () => {
    const overTeams = Array.from({ length: 2001 }, (_, i) => ({ teamId: `t-${i}` }));
    const svc1 = createTeamShareService({
      teamMember: { findMany: vi.fn(async () => overTeams) },
      teamDataGrant: { findMany: vi.fn(async () => []) },
    } as any);
    await expect(svc1.getActiveGrantedRelationIds('u-over', { companyId: COMPANY_ID })).rejects.toMatchObject({ status: 503, code: 'AUTHORIZATION_UNAVAILABLE' });

    // Chunked by 200 on 205 teamIds
    const teams205 = Array.from({ length: 205 }, (_, i) => ({ teamId: `t-${i}` }));
    const grantFindMany = vi.fn(async () => [{ entityId: 'rel-1' }]);
    const svc2 = createTeamShareService({
      teamMember: { findMany: vi.fn(async () => teams205) },
      teamDataGrant: { findMany: grantFindMany },
    } as any);
    const ids = await svc2.getActiveGrantedRelationIds('u-205', { fresh: true, companyId: COMPANY_ID });
    expect(ids).toEqual(['rel-1']);
    expect(grantFindMany).toHaveBeenCalledTimes(2); // 200 + 5
  });

  it('CO2-08: teamMembershipService, companyClient, companyEmploymentService, repository, and agentIdentities bound findMany with 200-chunking & 503 overflow', async () => {
    // teamMembershipService > 2000 candidates -> 503
    const overUsers = Array.from({ length: 2001 }, (_, i) => ({ id: `u-${i}`, displayName: `U${i}`, email: `u${i}@t.test`, status: 'active', deletedAt: null, passwordHash: 'x', metadata: {} }));
    const tmPrisma: any = {
      team: {
        findUnique: vi.fn(async () => ({ id: 't-1', departmentId: 'd-1', status: 'active', deletedAt: null, department: { id: 'd-1', parentId: 'd-root', status: 'active', companyId: COMPANY_ID } })),
        findFirst: vi.fn(async () => ({ id: 't-1', departmentId: 'd-1', status: 'active', deletedAt: null, department: { id: 'd-1', parentId: 'd-root', status: 'active', companyId: COMPANY_ID } })),
      },
      userAccount: { findMany: vi.fn(async () => overUsers) },
      teamMember: { findMany: vi.fn(async () => []) },
      employeeProfile: { findMany: vi.fn(async () => []) },
    };
    await expect(runWithCompanyContext(COMPANY_ID, () => listTeamMemberCandidates(tmPrisma, 't-1'))).rejects.toMatchObject({ status: 503 });

    // addExistingTeamMember > 500 memberships -> 503
    const overMemPrisma: any = {
      $transaction: vi.fn(async (fn: any) => fn({
        $queryRaw: vi.fn(async () => []),
        team: {
          findUnique: vi.fn(async () => ({ id: 't-1', departmentId: 'd-1', status: 'active', deletedAt: null, department: { id: 'd-1', parentId: 'd-root', status: 'active', companyId: COMPANY_ID } })),
          findFirst: vi.fn(async () => ({ id: 't-1', departmentId: 'd-1', status: 'active', deletedAt: null, department: { id: 'd-1', parentId: 'd-root', status: 'active', companyId: COMPANY_ID } })),
        },
        userAccount: { findFirst: vi.fn(async () => ({ id: 'u-1', status: 'active', deletedAt: null, passwordHash: 'x', metadata: {} })) },
        employeeProfile: { findMany: vi.fn(async () => []) },
        teamMember: { findMany: vi.fn(async () => Array.from({ length: 501 }, (_, i) => ({ teamId: `t-${i}` }))) },
      })),
    };
    await expect(runWithCompanyContext(COMPANY_ID, () => addExistingTeamMember(overMemPrisma, 't-1', 'u-1'))).rejects.toMatchObject({ status: 503 });

    // companyClient chunks userRole lookup by 200
    const userRoleFindMany = vi.fn(async () => []);
    const rawClient: any = {
      userAccount: { findMany: vi.fn(async () => Array.from({ length: 205 }, (_, i) => ({ id: `u-${i}`, displayName: `U${i}` }))) },
      userRole: { findMany: userRoleFindMany },
    };
    const scoped = companyHrClient(rawClient);
    await runWithCompanyContext(COMPANY_ID, () => scoped.userAccount.findMany({ where: {} }));
    expect(userRoleFindMany).toHaveBeenCalledTimes(2);

    // companyEmploymentService employeeNo cap > 10000 -> 503
    const empTx: any = {
      $queryRaw: vi.fn(async () => []),
      company: { findUnique: vi.fn(async () => ({ id: COMPANY_ID, status: 'active' })) },
      companyMember: {
        findFirst: vi.fn(async () => ({ companyId: COMPANY_ID, userId: 'u-1', status: 'active', user: { id: 'u-1', displayName: '员工', status: 'active', deletedAt: null, roles: [] } })),
        findUnique: vi.fn(async () => ({ companyId: COMPANY_ID, userId: 'u-1', status: 'active', user: { id: 'u-1', displayName: '员工', status: 'active', deletedAt: null, roles: [] } })),
      },
      userAccount: {
        findFirst: vi.fn(async () => ({ id: 'u-1', displayName: '员工', status: 'active', deletedAt: null, primaryDeptId: 'd-1', roles: [] })),
        findUnique: vi.fn(async () => ({ id: 'u-1', displayName: '员工', status: 'active', deletedAt: null, primaryDeptId: 'd-1', roles: [] })),
      },
      employeeProfile: {
        findUnique: vi.fn(async () => null),
        findMany: vi.fn(async () => Array.from({ length: 10001 }, (_, i) => ({ employeeNo: `E${String(i).padStart(5, '0')}` }))),
      },
    };
    const empSvc = createCompanyEmploymentService({ ...empTx, $transaction: vi.fn(async (fn: any) => fn(empTx)) } as any, makeActor(['hr:write']), COMPANY_ID);
    await expect(empSvc.upsertProfile({ userId: 'u-1', hireDate: '2026-06-15' })).rejects.toMatchObject({ statusCode: 503 });

    // agentIdentities loadIdentitiesByIds > 2000 -> 503
    const overIds = Array.from({ length: 2001 }, (_, i) => `00000000-0000-4000-8000-${String(i + 1).padStart(12, '0')}`);
    await expect(loadIdentitiesByIds({ mistCommandReceipt: { findMany: vi.fn() } }, WS_ID, overIds)).rejects.toMatchObject({ status: 503 });

    // repository listReviews > 200 workspaces -> 503
    const overWs = Array.from({ length: 201 }, (_, i) => ({ id: `w-${i}`, companyId: COMPANY_ID, state: makeState() }));
    const revDb: any = {
      mistWorkspace: { findMany: vi.fn(async () => overWs) },
    };
    revDb.$transaction = vi.fn(async (fn: any) => fn(revDb));
    const repo = new MistRepository(revDb, { createMistState } as any, undefined, async (_db: any, a: any) => a);
    await expect(repo.listReviews(makeActor(['approvals:read']))).rejects.toMatchObject({ status: 503, code: 'AUTHORIZATION_UNAVAILABLE' });
  });

  it('CO2-09: payable.request.decide (prepayment approve) and payable.prepayment.transfer enforce supplier availability while exempting reject and bill approval', () => {
    const state = makeState();
    let seq = 0;
    const ctx: MistContext = {
      id: () => `p-${++seq}`, now: '2026-06-15T04:00:00Z', actorName: '财务主管', actorId: 'u-fin',
      authority: {
        orderReviewerIds: { fabric: ['u-fin'], garment: ['u-fin'] },
        paymentTierReviewerIds: { pay_lt5: ['u-fin'], pay_gt5: ['u-fin'], pay_new_supplier: ['u-fin'] },
      } as any,
    };
    const makePo = (id: string, supplierId: string, supplier: string) => ({
      id, code: `PO-${id}`, orderId: 'o-1', lineId: 'l-1', kind: 'material', domain: 'fabric',
      supplierId, supplier, description: '面料', quantity: 100, unit: 'm', price: 100, currency: 'CNY',
      due: '2026-07-01', terms: '预付', destination: '上海', note: '', fileIds: [], state: 'approved',
      requesterId: 'u-req', createdBy: '业务', createdAt: '2026-06-01T00:00:00Z', reviewerIds: [], configVersions: {}, received: 0,
    } as any);
    state.orders = [{ id: 'o-1', code: 'SO-1', customerId: 'c-1', customer: 'NordicSilk AB', type: 'fabric', status: 'In Production', currency: 'USD' } as any];
    state.fulfillment.purchases = [
      makePo('po-pau-src', 's-paused', '暂停印染厂'),
      makePo('po-pau-dst', 's-paused', '暂停印染厂'),
      makePo('po-arc-src', 's-arch', '归档外协厂'),
    ];
    state.payables = {
      plans: [],
      bills: [],
      settlements: [{ id: 'st-1', code: 'ST-1', purchaseId: 'po-pau-src', purchaseCode: 'PO-po-pau-src', supplierId: 's-paused', supplier: '暂停印染厂', currency: 'CNY', final: true, state: 'confirmed', quantity: 0, amount: 0, prepaymentApplied: 0, confirmation: { prepaymentApplied: 0, at: '2026-06-02T00:00:00Z', actor: '财务' }, lines: [], receipts: [], submittedAt: '2026-06-01T00:00:00Z', submittedBy: '业务' } as any],
      requests: [
        {
          id: 'req-pre-pau', code: 'PR-1', purpose: 'prepayment', purchaseId: 'po-pau-src', purchaseCode: 'PO-po-pau-src',
          supplierId: 's-paused', supplier: '暂停印染厂', currency: 'CNY', amount: 1000, reason: '预付', fileIds: [],
          requesterId: 'u-req', requester: '业务', submittedAt: '2026-06-01T00:00:00Z', reviewerIds: ['u-fin'],
          tier: { cnyAmount: 1000, rate: '1', rateSource: 'CNY', firstPayment: false, levels: [{ level: 'pay_lt5', reviewerIds: ['u-fin'] }] },
          approvals: [], snapshot: [], state: 'pending', paymentHistory: [],
        } as any,
        {
          id: 'req-bill-pau', code: 'PR-2', purpose: 'bill', purchaseId: 'po-pau-src', purchaseCode: 'PO-po-pau-src',
          supplierId: 's-paused', supplier: '暂停印染厂', currency: 'CNY', amount: 1000, reason: '货款', fileIds: [], lines: [],
          requesterId: 'u-req', requester: '业务', submittedAt: '2026-06-01T00:00:00Z', reviewerIds: ['u-fin'],
          tier: { cnyAmount: 1000, rate: '1', rateSource: 'CNY', firstPayment: false, levels: [{ level: 'pay_lt5', reviewerIds: ['u-fin'] }] },
          approvals: [], snapshot: [], state: 'pending', paymentHistory: [],
        } as any,
      ],
      payments: [{ id: 'pay-1', code: 'PP-1', requestId: 'req-old', purchaseId: 'po-pau-src', supplierId: 's-paused', supplier: '暂停印染厂', purpose: 'prepayment', currency: 'CNY', amount: 1000, date: '2026-05-01', reference: 'REF-1', recordedAt: '2026-05-01T00:00:00Z', recordedBy: '财务' } as any],
      allocations: [], deductions: [], prepaymentMoves: [],
    } as any;

    // B-5: non-reviewer gets FORBIDDEN before leaking supplier pause/hold details
    expect(() => applyMistCommand(state, { type: 'payable.request.decide', payload: { id: 'req-pre-pau', decision: 'approved', note: '越权尝试' } } as any, { ...ctx, actorId: 'u-outsider' })).toThrow(/有效审批主管/);
    // Approving prepayment for paused supplier is blocked
    expect(() => applyMistCommand(state, { type: 'payable.request.decide', payload: { id: 'req-pre-pau', decision: 'approved', note: '同意' } } as any, ctx)).toThrow(/暂停|停用/);
    // Rejecting prepayment for paused supplier is strictly exempt
    expect((applyMistCommand(state, { type: 'payable.request.decide', payload: { id: 'req-pre-pau', decision: 'rejected', note: '退回' } } as any, ctx) as any).result?.id).toBe('req-pre-pau');
    // Approving bill payment for paused supplier (non-held) is strictly exempt
    expect((applyMistCommand(state, { type: 'payable.request.decide', payload: { id: 'req-bill-pau', decision: 'approved', note: '付已收货款' } } as any, ctx) as any).result?.id).toBe('req-bill-pau');
    // Transferring remaining prepayment to paused supplier's other PO is blocked
    expect(() => applyMistCommand(state, { type: 'payable.prepayment.transfer', payload: { purchaseId: 'po-pau-src', targetPurchaseId: 'po-pau-dst', amount: 500, reason: '转抵' } } as any, ctx)).toThrow(/暂停|停用/);
  });

  it('CO2-10: blocks sendWarehouse/receive to unavailable/archived/held supplier warehouse and prepareMaterialDelivery to unavailable/archived/held processor while keeping 3PL/company/factoryTransferId exemptions', () => {
    const state = makeState();
    let seq = 0;
    const ctx: MistContext = {
      id: () => `f-${++seq}`, now: '2026-06-15T04:00:00Z', actorName: '采购员', actorId: 'u-co2',
      members: [{ id: 'u-co2', name: '采购员', departmentGroups: ['fabric', 'garment'] }, { id: 'u-rev', name: '主管', departmentGroups: ['fabric', 'garment'] }] as any,
      authority: { orderReviewerIds: { fabric: ['u-rev'], garment: ['u-rev'] } } as any,
    };
    state.files.push({ id: 'f-po', name: 'po.pdf', mimeType: 'application/pdf', size: 10, storageKey: 'w/f-po', createdAt: ctx.now } as any);
    state.orders = [{ id: 'o-1', code: 'SO-1', customerId: 'c-1', customer: 'NordicSilk AB', type: 'fabric', season: 'AW26', lines: 1, qty: 1000, amount: 10000, currency: 'USD', due: '2026-07-01', progress: 0, state: '待生产', tone: 'neutral', owner: '采购员', ownerId: 'u-co2', img: 'fabric', checklist: [], handoffAt: null, createdAt: '2026-06-01T00:00:00Z', updatedAt: '2026-06-01T00:00:00Z' } as any];
    state.orderLines = [{ id: 'l-1', orderId: 'o-1', style: 'ST-1', name: '胚布', img: 'fabric', qty: 1000, unit: 'm', price: 10, state: 'open' } as any];
    Object.assign(state, applyMistCommand(state, { type: 'order.governance.saveDraft', payload: { orderId: 'o-1', input: { kind: 'external', poNumber: 'PO-CUST-1', incoterm: 'FOB', deliveryPlace: 'Shanghai', paymentMethod: 'TT', paymentNote: '30/70', preShipmentPercent: 30, confirmationFileIds: ['f-po'] } } } as any, ctx).state);
    Object.assign(state, applyMistCommand(state, { type: 'order.governance.submit', payload: { orderId: 'o-1' } } as any, ctx).state);
    Object.assign(state, applyMistCommand(state, { type: 'order.governance.decide', payload: { id: 'o-1', decision: 'approved', note: '批准' } } as any, { ...ctx, actorId: 'u-rev', actorName: '主管' }).state);
    state.fulfillment.warehouses = [
      { id: 'wh-co', code: 'WH-CO', name: '公司主仓', custodian: 'company', address: '上海', active: true } as any,
      { id: 'wh-3pl', code: 'WH-3PL', name: '华东三方仓储', custodian: 'supplier', supplierId: 's-3pl', address: '苏州', active: true } as any,
      { id: 'wh-paused', code: 'WH-PAU', name: '暂停印染外协仓', custodian: 'supplier', supplierId: 's-paused', address: '湖州', active: true } as any,
      { id: 'wh-arch', code: 'WH-ARC', name: '归档外协仓', custodian: 'supplier', supplierId: 's-arch', address: '吴江', active: true } as any,
      { id: 'wh-held', code: 'WH-HLD', name: '冻结外协仓', custodian: 'supplier', supplierId: 's-held', address: '绍兴', active: true } as any,
    ];
    state.fulfillment.purchases = [
      {
        id: 'po-mat', code: 'PO-MAT', orderId: 'o-1', lineId: 'l-1', kind: 'material', materialKind: 'greige', domain: 'fabric',
        supplierId: 's-ok', supplier: '盛泽精纺厂', description: '坯布', quantity: 500, unit: 'm', price: 10, currency: 'CNY',
        due: '2026-07-01', terms: '现结', destination: '上海', note: '', fileIds: [], state: 'approved',
        offlineSend: { at: '2026-06-01T00:00:00Z', evidence: '发出', fileIds: [], actor: '采购' },
        supplierConfirmation: { at: '2026-06-02T00:00:00Z', confirmedDue: '2026-07-01', evidence: '确认', fileIds: [], actor: '采购' },
        warehouseTransfers: [{ id: 'wt-existing', warehouseId: 'wh-paused', quantity: 50, evidence: '暂停前已发仓', at: '2026-04-20T00:00:00Z', actor: '采购' }],
        requesterId: 'u-co2', createdBy: '采购员', createdAt: '2026-06-01T00:00:00Z', reviewerIds: [], configVersions: {}, received: 0,
      } as any,
      {
        id: 'po-proc-pau', code: 'PO-PROC-PAU', orderId: 'o-1', lineId: 'l-1', kind: 'processing', domain: 'fabric',
        supplierId: 's-paused', supplier: '暂停印染厂', description: '印染加工', quantity: 500, unit: 'm', price: 5, currency: 'CNY',
        due: '2026-07-10', terms: '现结', destination: '湖州', note: '', fileIds: [], state: 'approved',
        offlineSend: { at: '2026-06-01T00:00:00Z', evidence: '发出', fileIds: [], actor: '采购' },
        supplierConfirmation: { at: '2026-06-02T00:00:00Z', confirmedDue: '2026-07-10', evidence: '确认', fileIds: [], actor: '采购' },
        requesterId: 'u-co2', createdBy: '采购员', createdAt: '2026-06-01T00:00:00Z', reviewerIds: [], configVersions: {}, received: 0,
      } as any,
    ];
    state.productions = [
      { id: 'pr-pau', sourcePurchaseId: 'po-proc-pau', code: 'FUL-PAU', orderId: 'o-1', lineId: 'l-1', order: 'SO-1', name: '印染', factory: '暂停印染厂', qty: 500, due: '2026-07-10', pct: 0, col: 'cut', risk: '' } as any,
    ];

    // sendWarehouse blocked for paused / archived / held supplier warehouses
    expect(() => applyMistCommand(state, { type: 'fulfillment.procurement.sendWarehouse', payload: { id: 'po-mat', warehouseId: 'wh-paused', quantity: 20, evidence: '发仓' } } as any, ctx)).toThrow(/暂停|停用/);
    expect(() => applyMistCommand(state, { type: 'fulfillment.procurement.sendWarehouse', payload: { id: 'po-mat', warehouseId: 'wh-arch', quantity: 20, evidence: '发仓' } } as any, ctx)).toThrow(/归档/);
    expect(() => applyMistCommand(state, { type: 'fulfillment.procurement.sendWarehouse', payload: { id: 'po-mat', warehouseId: 'wh-held', quantity: 20, evidence: '发仓' } } as any, ctx)).toThrow(/冻结/);
    // Exempt: active 3PL ('服务商') & company warehouse
    expect((applyMistCommand(state, { type: 'fulfillment.procurement.sendWarehouse', payload: { id: 'po-mat', warehouseId: 'wh-3pl', quantity: 20, evidence: '发三方仓' } } as any, ctx) as any).result?.id).toBeTruthy();
    expect((applyMistCommand(state, { type: 'fulfillment.procurement.sendWarehouse', payload: { id: 'po-mat', warehouseId: 'wh-co', quantity: 20, evidence: '发公司仓' } } as any, ctx) as any).result?.id).toBeTruthy();

    // Direct receive to paused/archived/held supplier warehouse blocked; existing in-transit factoryTransferId exempt!
    expect(() => applyMistCommand(state, { type: 'fulfillment.procurement.receive', payload: { id: 'po-mat', quantity: 10, rejected: 0, destination: 'warehouse', warehouseId: 'wh-paused', location: 'A1', date: '2026-06-15', evidence: '直收', fileIds: [] } } as any, ctx)).toThrow(/暂停|停用/);
    expect((applyMistCommand(state, { type: 'fulfillment.procurement.receive', payload: { id: 'po-mat', factoryTransferId: 'wt-existing', quantity: 10, rejected: 0, destination: 'warehouse', warehouseId: 'wh-paused', location: 'A1', date: '2026-06-15', evidence: '在途点收', fileIds: [] } } as any, ctx) as any).result?.id).toBeTruthy();

    // Material delivery to paused processing supplier blocked
    expect(() => applyMistCommand(state, { type: 'fulfillment.procurement.receive', payload: { id: 'po-mat', quantity: 10, rejected: 0, destination: 'supplier', targetProductionId: 'pr-pau', location: '湖州', date: '2026-06-15', evidence: '发料印染', fileIds: [] } } as any, ctx)).toThrow(/暂停|停用/);
  });
});
