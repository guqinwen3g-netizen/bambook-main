import { afterEach, describe, expect, it, vi } from 'vitest';
import express from 'express';
import request from 'supertest';
import { createAuthService } from '../auth/service';
import { runWithCompanyContext } from '../auth/requestCompanyContext';
import { companyHrClient } from '../hr/companyClient';
import { createHRRouter } from '../hr/route';
import { createCompanyEmploymentService } from '../hr/companyEmploymentService';
import { addExistingTeamMember } from '../hr/teamMembershipService';
import { createTeamShareService } from '../teams/teamShareService';
import { MarketQuoteWorker, type MarketStore } from '../ai/marketQuotes';
import { teamRow, teamWeeklyReport } from '../shared/mistTeam';
import { buildDailyBriefFacts } from './dailyBrief';
import { applySampleRequestCommand } from '../shared/mistSampleRequests';
import { applyQcDispositionCommand } from '../shared/mistQcDisposition';
import { resolveTeamScope } from '../shared/mistTeamScope';
import { scopedTargetViolation, scopedVisibility, scopedWriteViolation, type MistDataScope } from '../shared/mistDataScopeCore';
import { createMistState } from '../shared/mistWorkspace';
import { runQuoteCostAdvisor } from './quoteCostAdvisor';
import { quotationCostingTarget } from '../shared/mistQuotationCosting';
import { closePdfBrowser, renderHtmlToPdf, resetPdfBrowserForTest } from '../templates/pdf';

const COMPANY_ID = 'cmp_wave_z2';
const authSvc = createAuthService();

function createBaseMistState() {
  return createMistState(
    { now: '2026-12-28T00:00:00Z', actorId: 'u_admin', actorName: 'Admin', id: () => 'id_base' },
    'empty',
  );
}

function makeToken(permissions: string[], userId = 'u_admin', companyId: string | null = COMPANY_ID) {
  return authSvc.signToken({
    userId,
    username: userId,
    displayName: 'Test Actor',
    role: permissions.includes('*') ? 'owner' : 'hr',
    roles: permissions.includes('*') ? ['owner'] : ['hr'],
    permissions,
    companyId,
    primaryDeptId: 'd_root',
    departmentIds: ['d_root'],
  } as any);
}

describe('Wave Z2 Backend HR, TeamScope, PDF & ERP Guards (12 fixes)', () => {
  afterEach(async () => {
    vi.restoreAllMocks();
    vi.doUnmock('playwright');
    await closePdfBrowser();
    resetPdfBrowserForTest();
  });

  it('Z2-01 P0: companyHrClient allows read-only companyMember & HR POST/PATCH /teams succeeds with active leader and rejects non-member', async () => {
    const memberFindFirst = vi.fn(async ({ where }: any) => {
      const uid = where?.userId;
      if (uid === 'u_leader') return { status: 'active' };
      if (uid === 'u_suspended') return { status: 'suspended' };
      return null;
    });
    const basePrisma: any = {
      department: {
        findFirst: vi.fn(async () => ({ id: 'd_sales', parentId: 'd_root', status: 'active', companyId: COMPANY_ID })),
        findUnique: vi.fn(async () => ({ id: 'd_sales', parentId: 'd_root', status: 'active', companyId: COMPANY_ID })),
      },
      userAccount: {
        findFirst: vi.fn(async ({ where }: any) => ({ id: where.id, status: 'active', deletedAt: null })),
      },
      userRole: {
        findFirst: vi.fn(async () => ({ id: 'ur_1', user: { status: 'active', deletedAt: null } })),
        findMany: vi.fn(async () => []),
      },
      companyMember: {
        findFirst: memberFindFirst,
        findMany: vi.fn(async () => []),
        count: vi.fn(async () => 1),
        updateMany: vi.fn(async () => ({ count: 1 })),
      },
      employeeProfile: {
        findFirst: vi.fn(async () => ({ employmentStatus: 'Regular' })),
      },
      team: {
        create: vi.fn(async ({ data }: any) => ({ ...data, status: 'active', updatedAt: new Date() })),
        findFirst: vi.fn(async () => ({ id: 't_1', name: 'A组', leaderId: 'u_leader', departmentId: 'd_sales', status: 'active', deletedAt: null, updatedAt: new Date('2026-12-20T00:00:00Z') })),
        updateMany: vi.fn(async () => ({ count: 1 })),
      },
      teamMember: {
        updateMany: vi.fn(async () => ({ count: 1 })),
      },
      auditLog: { create: vi.fn(async ({ data }: any) => data) },
    };
    basePrisma.$transaction = vi.fn(async (fn: any) => fn(basePrisma));
    const scoped = companyHrClient(basePrisma);

    // companyMember writes stay blocked under companyHrClient
    await expect(
      runWithCompanyContext(COMPANY_ID, () => (scoped as any).companyMember.updateMany({ where: {}, data: { status: 'disabled' } })),
    ).rejects.toThrow(/公司隔离/);

    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => { runWithCompanyContext(COMPANY_ID, () => next()); });
    app.use('/hr', createHRRouter({ prisma: scoped }));
    const token = makeToken(['*']);

    // Active member succeeds (no 403 TENANT_ROUTE_UNAVAILABLE!)
    const okRes = await request(app).post('/hr/teams').set('Authorization', `Bearer ${token}`).send({ name: '成衣一组', departmentId: 'd_sales', leaderId: 'u_leader' });
    expect(okRes.status).toBe(200);
    expect(memberFindFirst).toHaveBeenCalled();

    // Missing companyMember rejected 400
    const missingRes = await request(app).post('/hr/teams').set('Authorization', `Bearer ${token}`).send({ name: '成衣二组', departmentId: 'd_sales', leaderId: 'u_outsider' });
    expect(missingRes.status).toBe(400);

    // Suspended member rejected 400
    const suspRes = await request(app).post('/hr/teams').set('Authorization', `Bearer ${token}`).send({ name: '成衣三组', departmentId: 'd_sales', leaderId: 'u_suspended' });
    expect(suspRes.status).toBe(400);

    // Z2-05: PATCH /teams/:id changing leaderId demotes old TeamMember.role='leader' to 'member'
    const patchRes = await request(app).patch('/hr/teams/t_1').set('Authorization', `Bearer ${token}`).send({ leaderId: null });
    expect(patchRes.status).toBe(200);
    expect(basePrisma.teamMember.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ teamId: 't_1', role: 'leader', leftAt: null }),
      data: { role: 'member' },
    }));
  });

  it('Z2-02 P0: consolidated shipments block cross-team customs & documents visibility and writes while keeping unpacked preparing shipments visible', () => {
    const state = createBaseMistState();
    state.orders = [
      { id: 'ord_a', code: 'SO-A', customerId: 'cust_a', customer: 'A', type: 'garment', season: 'AW26', ownerId: 'u_a', due: '2026-12-30', progress: 50, amount: 1000, currency: 'USD', state: '生产中', tone: 'accent' } as any,
      { id: 'ord_b', code: 'SO-B', customerId: 'cust_b', customer: 'B', type: 'garment', season: 'AW26', ownerId: 'u_b', due: '2026-12-30', progress: 50, amount: 2000, currency: 'USD', state: '生产中', tone: 'accent' } as any,
    ];
    state.orderLines = [
      { id: 'line_a', orderId: 'ord_a', name: 'Coat A', style: 'ST-A', qty: 100 } as any,
      { id: 'line_b', orderId: 'ord_b', name: 'Coat B', style: 'ST-B', qty: 200 } as any,
    ];
    state.fulfillment.packing = [
      { id: 'pack_a', shipmentId: 'shp_shared', lineId: 'line_a' } as any,
      { id: 'pack_b', shipmentId: 'shp_shared', lineId: 'line_b' } as any,
    ];
    state.fulfillment.shipments = [
      { id: 'shp_shared', code: 'SHP-1', state: 'departed', lines: [{ orderId: 'ord_a', lineId: 'line_a', qty: 100 }, { orderId: 'ord_b', lineId: 'line_b', qty: 200 }] } as any,
      { id: 'shp_prep', code: 'SHP-2', state: 'preparing', lines: [{ orderId: 'ord_a', lineId: 'line_a', qty: 50 }] } as any,
    ];
    state.fulfillment.customs = [
      { id: 'cus_shared', shipmentId: 'shp_shared', status: 'draft', declarationNo: 'DEC-1' } as any,
      { id: 'cus_own', shipmentId: 'shp_prep', status: 'draft', declarationNo: 'DEC-2' } as any,
    ];
    state.fulfillment.documents = [
      { id: 'doc_shared', shipmentId: 'shp_shared', orderId: 'ord_a', type: 'CI', status: 'draft' } as any,
      { id: 'doc_own', shipmentId: 'shp_prep', orderId: 'ord_a', type: 'CI', status: 'draft' } as any,
    ];

    const resolved = resolveTeamScope(state, { conditions: [{ id: 'c1', customerId: 'cust_a' }], picks: [], exclusions: [] });
    // Unpacked preparing shipment is included in team scope records
    expect(resolved.records['fulfillment.shipments']?.has('shp_prep')).toBe(true);

    state.teamScopes = [{ teamId: 't_a', teamName: 'A', conditions: [{ id: 'c1', customerId: 'cust_a' }], picks: [], exclusions: [], updatedAt: '2026-12-28T00:00:00Z', updatedById: 'u_admin', updatedBy: 'Admin', history: [] }] as any;
    const scope: MistDataScope = {
      actorId: 'u_a',
      userIds: ['u_a'],
      teamIds: ['t_a'],
    };

    const vis = scopedVisibility(state, scope, false);
    // Shared shipment's customs & documents are excluded from restricted visibility
    expect(vis.get('fulfillment.customs')?.has('cus_shared')).toBe(false);
    expect(vis.get('fulfillment.documents')?.has('doc_shared')).toBe(false);
    // Owned shipment's customs & documents remain visible
    expect(vis.get('fulfillment.customs')?.has('cus_own')).toBe(true);
    expect(vis.get('fulfillment.documents')?.has('doc_own')).toBe(true);

    expect(scopedTargetViolation(state, scope, { type: 'fulfillment.customs.save', payload: { id: 'cus_shared', shipmentId: 'shp_shared' } })).toEqual({ path: 'fulfillment.customs', id: 'cus_shared' });
    expect(scopedTargetViolation(state, scope, { type: 'fulfillment.documents.void', payload: { id: 'doc_shared' } })).toEqual({ path: 'fulfillment.documents', id: 'doc_shared' });
    expect(scopedTargetViolation(state, scope, { type: 'fulfillment.customs.save', payload: { id: 'cus_own', shipmentId: 'shp_prep' } })).toBeNull();

    // Defense-in-depth write violation blocks mutating or creating customs/docs on partial shipment
    const afterMutate = structuredClone(state);
    afterMutate.fulfillment.customs[0].status = 'cleared';
    expect(scopedWriteViolation(state, afterMutate, scope)).toEqual({ path: 'fulfillment.customs', id: 'cus_shared' });

    const afterCreateDoc = structuredClone(state);
    afterCreateDoc.fulfillment.documents.push({ id: 'doc_new', shipmentId: 'shp_shared', orderId: 'ord_a', type: 'PL', status: 'draft' } as any);
    expect(scopedWriteViolation(state, afterCreateDoc, scope)).toEqual({ path: 'fulfillment.documents', id: 'doc_new' });
  });

  it('Z2-03: GET /hr/teams/:id/overview enforces business read permission and groups multi-currency totals separately', async () => {
    const prisma: any = {
      team: { findFirst: vi.fn(async () => ({ id: 't_1', name: 'Team 1', description: null, leaderId: null, departmentId: 'd_1' })) },
      teamDataGrant: { findMany: vi.fn(async () => [{ id: 'g_1', teamId: 't_1', entityType: 'relation', entityId: 'rel_1' }]) },
      relation: { findMany: vi.fn(async () => [{ id: 'rel_1', name: 'Cust A', stage: 'active', tier: 'A', ownerId: 'u_1' }]) },
      order: {
        findMany: vi.fn(async () => [
          { id: 'o1', poNumber: 'PO-1', status: 'IN_PROGRESS', quoteAmount: 1000, currency: 'USD', customerRelationId: 'rel_1' },
          { id: 'o2', poNumber: 'PO-2', status: 'IN_PROGRESS', quoteAmount: 7000, currency: 'CNY', customerRelationId: 'rel_1' },
        ]),
      },
    };
    const app = express();
    app.use(express.json());
    app.use('/hr', createHRRouter({ prisma, requireAuth: true }));

    // HR-only token without relations:read / orders:read / crm:read is rejected with 403
    const hrOnlyToken = makeToken(['hr:read'], 'u_hr', COMPANY_ID);
    const denied = await request(app).get('/hr/teams/t_1/overview').set('Authorization', `Bearer ${hrOnlyToken}`);
    expect(denied.status).toBe(403);
    expect(denied.body.error).toBe('FORBIDDEN');

    // Legacy/non-auth mode groups currencies instead of summing USD + CNY
    const legacyApp = express();
    legacyApp.use(express.json());
    legacyApp.use('/hr', createHRRouter({ prisma, requireAuth: false }));
    const okRes = await request(legacyApp).get('/hr/teams/t_1/overview');
    expect(okRes.status).toBe(200);
    expect(okRes.body.overview.orderStats.mixedCurrency).toBe(true);
    expect(okRes.body.overview.orderStats.totalAmount).toBeNull();
    expect(okRes.body.overview.orderStats.amountByCurrency).toEqual({ USD: 1000, CNY: 7000 });
    expect(okRes.body.overview.orderStats.byStatus.IN_PROGRESS.amount).toBeNull();
    expect(okRes.body.overview.orderStats.byStatus.IN_PROGRESS.amountByCurrency).toEqual({ USD: 1000, CNY: 7000 });
  });

  it('Z2-04: timed-out preview PDF render retires browser without killing concurrent formal render, then closes it once active count hits 0', async () => {
    let releaseFormal!: () => void;
    const formalGate = new Promise<void>(resolve => { releaseFormal = resolve; });
    let pageCalls = 0;
    const browserClose = vi.fn(async () => {});
    const fakeBrowser = {
      isConnected: () => true,
      on: vi.fn(),
      close: browserClose,
      newContext: vi.fn(async () => ({
        route: vi.fn(async () => {}),
        close: vi.fn(async () => {}),
        newPage: vi.fn(async () => {
          const idx = ++pageCalls;
          return {
            setContent: vi.fn(async () => {}),
            evaluate: vi.fn(async () => true),
            close: vi.fn(async () => {}),
            pdf: vi.fn(async () => {
              if (idx === 1) {
                await formalGate;
                return Buffer.from('%PDF-1.4 formal');
              }
              return new Promise(() => {});
            }),
          };
        }),
      })),
    };
    vi.doMock('playwright', () => ({
      chromium: { launch: vi.fn(async () => fakeBrowser) },
    }));
    resetPdfBrowserForTest({ idleCloseMs: 60_000 });

    const formalPromise = renderHtmlToPdf('<html><body>formal</body></html>', { lane: 'write', timeoutMs: 2000 });
    // Let formal acquire page 1 first
    await new Promise(r => setTimeout(r, 20));
    const previewPromise = renderHtmlToPdf('<html><body>preview</body></html>', { lane: 'preview', timeoutMs: 60 });

    await expect(previewPromise).rejects.toMatchObject({ code: 'PDF_RENDER_TIMEOUT' });
    // Crucial: browser must NOT be killed while formal render is still active
    expect(browserClose).not.toHaveBeenCalled();

    releaseFormal();
    const formalResult = await formalPromise;
    expect(formalResult.pdf.toString()).toContain('%PDF-1.4 formal');
    await new Promise(r => setTimeout(r, 20));
    // Once concurrent formal render completes, retired browser is closed cleanly
    expect(browserClose).toHaveBeenCalledTimes(1);
  });

  it('Z2-05: Suspend demotes TeamMember.role to member & isTeamLeader rejects ghost leader when team.leaderId points to someone else', async () => {
    const teamMemberUpdateMany = vi.fn(async () => ({ count: 1 }));
    const tx: any = {
      $queryRaw: vi.fn(async () => []),
      company: { findUnique: vi.fn(async () => ({ id: COMPANY_ID, status: 'active' })) },
      userAccount: { update: vi.fn(async () => ({})) },
      companyMember: { findUnique: vi.fn(async () => ({ companyId: COMPANY_ID, userId: 'u_emp', status: 'active', user: { id: 'u_emp', status: 'active', deletedAt: null, roles: [] } })), update: vi.fn(async () => ({})) },
      employeeProfile: {
        findUnique: vi.fn(async () => ({ id: 'ep_1', companyId: COMPANY_ID, userId: 'u_emp', employmentStatus: 'Regular', hireDate: '2025-01-01', departmentId: 'd_1', positionId: 'p_1', deletedAt: null, updatedAt: new Date('2026-12-20T00:00:00Z') })),
        update: vi.fn(async ({ data }: any) => ({ id: 'ep_1', ...data })),
      },
      employmentEvent: {
        findFirst: vi.fn(async () => null),
        create: vi.fn(async ({ data }: any) => ({ id: 'ev_1', ...data })),
      },
      team: { updateMany: vi.fn(async () => ({ count: 1 })) },
      teamMember: { updateMany: teamMemberUpdateMany },
      department: { updateMany: vi.fn(async () => ({ count: 0 })) },
      orderApprovalAuthority: { updateMany: vi.fn(async () => ({ count: 0 })) },
      auditLog: { create: vi.fn(async ({ data }: any) => data) },
    };
    tx.$transaction = vi.fn(async (fn: any) => fn(tx));

    const svc = createCompanyEmploymentService(tx, COMPANY_ID, 'u_admin');
    await svc.recordEmploymentEvent('u_admin', { userId: 'u_emp', type: 'Suspend', effectiveDate: '2026-12-28', reason: '停职核查' });
    expect(teamMemberUpdateMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ userId: 'u_emp', role: 'leader', leftAt: null }),
      data: { role: 'member' },
    }));

    // Ghost leader with stale TeamMember.role='leader' when team.leaderId is another user is rejected
    const sharePrisma: any = {
      teamMember: { findFirst: vi.fn(async () => ({ id: 'tm_ghost' })) },
      team: { findFirst: vi.fn(async () => ({ leaderId: 'u_new_leader' })) },
    };
    const shareSvc = createTeamShareService(sharePrisma);
    expect(await shareSvc.canManageTeam({ userId: 'u_old_leader', role: 'sales', roles: ['sales'], permissions: [], companyId: COMPANY_ID } as any, 't_1')).toBe(false);
  });

  it('Z2-06: addExistingTeamMember fails closed on companyId===null and acquires Team FOR SHARE lock before UserAccount lock', async () => {
    const queries: string[] = [];
    const team = { id: 't_1', departmentId: 'd_1', status: 'active', deletedAt: null, department: { parentId: 'd_root', status: 'active', companyId: COMPANY_ID } };
    const user = { id: 'u_1', status: 'active', deletedAt: null, passwordHash: 'h', primaryDeptId: 'd_1', metadata: {} };
    const tx: any = {
      $queryRaw: vi.fn(async (strings: TemplateStringsArray) => { queries.push(strings.join('?')); return []; }),
      team: { findUnique: vi.fn(async () => team) },
      userAccount: { findFirst: vi.fn(async () => user), findUnique: vi.fn(async () => user) },
      teamMember: { findMany: vi.fn(async () => []), upsert: vi.fn(async ({ create }: any) => create) },
    };
    const db: any = { ...tx, $transaction: vi.fn(async (fn: any) => fn(tx)) };

    await expect(runWithCompanyContext(null, () => addExistingTeamMember(db, 't_1', 'u_1'))).rejects.toMatchObject({ status: 403 });
    expect(queries).toHaveLength(0);

    await runWithCompanyContext(COMPANY_ID, () => addExistingTeamMember(db, 't_1', 'u_1'));
    expect(queries[0]).toContain('FROM "Company"');
    expect(queries[0]).toContain('FOR NO KEY UPDATE');
    expect(queries[1]).toContain('FROM "Team"');
    expect(queries[1]).toContain('FOR SHARE');
    expect(queries[2]).toContain('FROM "UserAccount"');
  });

  it('Z2-07: MarketQuoteWorker.tick routes store.latest() read failures to onError without unhandled rejection', async () => {
    const onError = vi.fn();
    const brokenStore: MarketStore = {
      latest: () => { throw new Error('CORRUPT_JSON'); },
      add: vi.fn(),
      history: () => [],
    } as any;
    const worker = new MarketQuoteWorker(brokenStore, { onError });
    await expect(worker.tick()).resolves.toBeUndefined();
    expect(onError).toHaveBeenCalledWith('CORRUPT_JSON');
  });

  it('Z2-08 & Z2-09: mistTeam and dailyBrief exclude closed devs, voided followUps, and completed/archived QC versions', () => {
    const state = createBaseMistState();
    state.customers = [{ id: 'c1', code: 'C1', name: 'Cust 1', ownerId: 'u1', since: '2025-01-01' } as any];
    state.devs = [
      { id: 'd_open', code: 'DEV-1', name: 'Open Dev', ownerId: 'u1', stage: 2, due: '2026-12-30' } as any,
      { id: 'd_closed', code: 'DEV-2', name: 'Closed Dev', ownerId: 'u1', stage: 2, due: '2026-12-30', closure: { kind: 'cancelled', at: '2026-12-01' } } as any,
    ];
    state.versions = [
      { id: 'v_pending', devId: 'd_open', label: 'R1-A', returnedAt: '2026-12-20', qc: null, archivedAt: null } as any,
      { id: 'v_closed_dev', devId: 'd_closed', label: 'R1-B', returnedAt: '2026-12-20', qc: null, archivedAt: null } as any,
      { id: 'v_decided', devId: 'd_open', label: 'R1-C', returnedAt: '2026-12-20', qc: null, qcDecision: { kind: 'drop' }, archivedAt: null } as any,
      { id: 'v_ended', devId: 'd_open', label: 'R1-D', returnedAt: '2026-12-20', qc: null, taskEnd: { at: '2026-12-21' }, archivedAt: null } as any,
      { id: 'v_archived', devId: 'd_open', label: 'R1-E', returnedAt: '2026-12-20', qc: null, archivedAt: '2026-12-21' } as any,
    ];
    state.crm = {
      opportunities: [],
      followUps: [
        { id: 'f_void', customerId: 'c1', at: '2026-12-27', voided: true } as any,
      ],
    } as any;

    const row = teamRow(state, { id: 'u1', name: 'U1' }, '2026-12-28');
    expect(row.devs.map(d => d.id)).toEqual(['d_open']);
    // Voided follow-up does not prevent customer from being dormant
    expect(row.dormant.map(c => c.id)).toEqual(['c1']);

    const weekly = teamWeeklyReport(state, [{ id: 'u1', name: 'U1', groups: [] }], { id: 'u1', owner: true }, '2026-12-22', '2026-12-28');
    expect(weekly.rows[0].followUps).toBe(0);

    const brief = buildDailyBriefFacts(
      { id: 'ws_1', ownerId: 'u1', revision: 1, state } as any,
      { userId: 'u1', displayName: 'U1', roles: ['owner'], permissions: ['*'] } as any,
      '2026-12-28',
      'zh-CN',
    );
    const devFact = brief.facts.find(f => f.category === 'development');
    const qcFact = brief.facts.find(f => f.category === 'qc');
    expect(devFact?.title).toContain('1 个开发案');
    expect(qcFact?.title).toContain('1 项 QC');
  });

  it('Z2-10: sample.request.invoice allows reusing an invoice number from a voided invoice', () => {
    const state = createBaseMistState();
    state.files = [{ id: 'f_inv', name: 'inv.pdf' } as any];
    state.invoices = [{ id: 'inv_void', code: 'SF-2026-001', voidedAt: '2026-12-20T00:00:00Z' } as any];
    state.sampleRequests = [{
      id: 'sr_1', code: 'SR-1', customerId: 'c1', customer: 'Cust 1', state: 'sent',
      fee: { amount: 150, currency: 'USD', invoiceId: 'inv_void', invoiceCode: 'SF-2026-001' },
    } as any];

    const res = applySampleRequestCommand(
      state,
      { type: 'sample.request.invoice', payload: { id: 'sr_1', number: 'SF-2026-001', due: '2026-12-31', fileIds: ['f_inv'] } },
      { now: '2026-12-28T02:00:00Z', actorId: 'u1', actorName: 'U1', id: () => 'inv_reissued' } as any,
    );
    expect(res.invoiceId).toBe('inv_reissued');
  });

  it('Z2-11: quoteCostAdvisor converts extreme strategy margin calculation overflow into controlled 502 MIST_AI_INVALID_RESULT', async () => {
    const state = createBaseMistState();
    const line: any = {
      id: 'ql1',
      name: 'Garment A',
      style: 'G-01',
      productId: '',
      sourceDevId: '',
      sourceVersionId: '',
      specification: 'spec',
      qty: '10',
      unit: '件',
      price: '100.00',
      cost: '',
      amount: '1000.00',
    };
    const quote: any = {
      id: 'q1',
      code: 'QT-1',
      status: 'Draft',
      customerId: 'c1',
      customer: 'Cust A',
      currency: 'USD',
      season: 'AW',
      validUntil: '2026-12-31',
      deliveryTerms: 'FOB 上海',
      paymentTerms: 'T/T',
      lines: [line],
      total: '1000.00',
      deliveryEvidence: '',
      responseEvidence: '',
      approval: null,
      convertedOrderId: null,
      createdAt: '2026-12-01T00:00:00Z',
      updatedAt: '2026-12-01T00:00:00Z',
      fileIds: [],
      note: '',
    };
    state.market.quotations = [quote];
    const workspace: any = { id: 'ws_1', ownerId: 'u1', revision: 1, state };
    const actor: any = { userId: 'u1', displayName: 'U1', companyId: COMPANY_ID, roles: ['owner'], permissions: ['*'] };
    const complete = vi.fn(async () => JSON.stringify({
      summary: '建议超高毛利',
      risks: [],
      questions: [],
      sources: ['quote-line:q1:ql1'],
      strategy: { method: 'margin', targetPercent: '99.9', reason: '极高毛利率测试' },
    }));
    const deps = {
      providers: () => [{ id: 'test', model: 'test', baseUrl: 'https://invalid.test/v1', apiKey: 'not-a-real-key' }],
      complete,
    };

    await expect(
      runQuoteCostAdvisor(
        {
          workspace,
          actor,
          body: {
            quotationId: 'q1',
            lineId: 'ql1',
            expectedRevision: 1,
            expectedTarget: quotationCostingTarget(quote, line),
            consent: true,
            input: {
              mode: 'breakdown',
              currency: 'USD',
              unit: '件',
              sourceSpecification: 'spec',
              supplierId: '',
              supplierPrice: '',
              sourceDate: '2026-12-28',
              sourceValidUntil: '',
              sourceTerms: 'FOB',
              basis: 'test',
              fileIds: [],
              components: [
                {
                  kind: 'cmt',
                  description: 'CMT',
                  quantity: '1',
                  unit: '件',
                  unitPrice: '500000000',
                  lossPercent: '0',
                  basis: 'test',
                  outsideSupplierPrice: false,
                },
              ],
              method: 'markup',
              targetPercent: '20',
              strategyBasis: 'test',
              proposedPrice: '600000000',
            },
          },
        },
        deps as any,
      ),
    ).rejects.toMatchObject({ status: 502, code: 'MIST_AI_INVALID_RESULT' });
  });

  it('Z2-12: mistQcDisposition enforces cumulative non-rejected chargebacks cannot exceed purchase contract amount', () => {
    const state = createBaseMistState();
    state.orders = [{ id: 'ord_1', code: 'SO-1', ownerId: 'u1', type: 'garment' } as any];
    state.orderLines = [{ id: 'line_1', orderId: 'ord_1', name: 'Coat', style: 'ST-1' } as any];
    state.fulfillment.purchases = [{ id: 'po_1', code: 'PO-1', state: 'approved', orderId: 'ord_1', lineId: 'line_1', quantity: 100, price: 10, currency: 'USD' } as any];
    state.fulfillment.qcReports = [{ id: 'rep_1', result: 'reject' } as any];
    state.fulfillment.qcTasks = [{
      id: 'qc_1',
      code: 'QC-1',
      kind: 'production',
      state: 'blocked',
      factory: 'Factory A',
      source: { kind: 'orderLine', orderId: 'ord_1', lineId: 'line_1' },
      reportIds: ['rep_1'],
      dispositions: [
        { id: 'disp_prev', kind: 'chargeback', reportId: 'rep_1', purchaseId: 'po_1', purchaseCode: 'PO-1', amount: 700, currency: 'USD', status: 'open', note: '首次扣款', fileIds: [], requesterId: 'u1', requester: 'U1', at: '2026-12-20T00:00:00Z' },
      ],
    } as any];

    // Adding 400 makes cumulative 1100 > contract 1000 -> rejected!
    expect(() =>
      applyQcDispositionCommand(
        state,
        { type: 'fulfillment.qc.dispose', payload: { id: 'qc_1', kind: 'chargeback', purchaseId: 'po_1', amount: 400, note: '二次扣款' } },
        { now: '2026-12-28T02:00:00Z', actorId: 'u1', actorName: 'U1', id: () => 'disp_2' } as any,
      ),
    ).toThrow(/累计质量扣款/);

    // Adding 300 makes cumulative 1000 <= contract 1000 -> accepted!
    const ok = applyQcDispositionCommand(
      state,
      { type: 'fulfillment.qc.dispose', payload: { id: 'qc_1', kind: 'chargeback', purchaseId: 'po_1', amount: 300, note: '足额扣款' } },
      { now: '2026-12-28T02:00:00Z', actorId: 'u1', actorName: 'U1', id: () => 'disp_3' } as any,
    );
    expect(ok.dispositionId).toBe('disp_3');
  });
});
