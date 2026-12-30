import { describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import request from 'supertest';
import {
  applyMistCommand,
  createMistState,
  getMistReviewTasks,
  mistCommandPermission,
  normalizeMistState,
  type MistCommand,
  type MistContext,
  type MistState,
} from '../shared/mistWorkspace';
import { maskCommandOutputResult, maskCommandOutputText, maskSensitiveCommandInput, projectReviewTask, projectState, stripApprovalMarginDetails } from './access';
import { agentGet } from './agentRead';
import { erpReadKeys, MistRepository, shipmentReadKeys } from './repository';
import { MistPrivateFiles } from './files';
import { MemoryMistDatabase } from './__tests__/support';
import { createPlatformRouter } from '../platform/route';
import { createAuthService } from '../auth/service';
import type { TokenPayload } from '../auth/tokenService';

const NOW = '2026-12-29T09:00:00.000Z';
const COMPANY_A = '99999999-9999-4999-8999-999999999992';

function makeState(seed: 'empty' | 'demo' = 'demo'): MistState {
  let seq = 0;
  const ctx: MistContext = { id: () => `bg2-${++seq}`, actorId: 'owner-1', actorName: '管理员', now: NOW };
  return createMistState(ctx, seed);
}

function makeActor(id: string, permissions: string[], overrides: Partial<TokenPayload> = {}): TokenPayload {
  return {
    userId: id,
    email: `${id}@demo.local`,
    displayName: id,
    companyId: COMPANY_A,
    roles: ['member'],
    departmentIds: [],
    permissions: permissions as any,
    ...overrides,
  } as TokenPayload;
}

function makeRepo(db: MemoryMistDatabase) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bg2-files-'));
  const files = new MistPrivateFiles(dir);
  return new MistRepository(
    db as any,
    { createMistState, applyMistCommand, mistCommandPermission, getMistReviewTasks, normalizeMistState },
    files,
    async (_db, prior) => prior,
    () => new Date(NOW),
  );
}

describe('Wave BG2: CRM hidden links, supplier privacy decoupling, trial approval mask, platform TOCTOU, rebase keys, malformed arrays & create caps', () => {
  it('BG1-03 (server): crm.opportunity.save preserves hidden existing links while rejecting unauthorized newly added links', async () => {
    const db = new MemoryMistDatabase();
    const state = makeState('demo');
    const c = state.customers[0];
    const order = state.orders.find(o => o.customerId === c.id)!;
    const otherOrder = state.orders.find(o => o.customerId === c.id && o.id !== order.id) || {
      ...order, id: 'o-extra-bg2', code: 'SO-EXTRA-BG2',
    };
    if (!state.orders.some(o => o.id === otherOrder.id)) state.orders.push(otherOrder);
    const oppId = 'opp-bg2-hidden';
    state.crm.opportunities.push({
      id: oppId,
      customerId: c.id,
      title: '测试商机',
      domain: 'garment',
      stage: 'quoting',
      amount: '10000',
      currency: 'USD',
      expectedDate: '2026-12-31',
      owner: '业务员',
      ownerId: 'u-crm',
      note: '原备注',
      lossReason: '',
      devIds: [],
      quotationIds: [],
      orderIds: [order.id],
      history: [{ at: NOW, actor: '业务员', from: null, to: 'intent', note: '建' }],
      createdAt: NOW,
      updatedAt: NOW,
    });
    const wsId = '88888888-8888-4888-8888-888888888881';
    db.companies.push({ id: COMPANY_A, name: '演示公司' });
    db.accounts.set('u-crm', { displayName: '业务员', status: 'active' });
    db.companyMembers.push({ companyId: COMPANY_A, userId: 'u-crm', status: 'active' });
    db.workspaces.set(wsId, {
      id: wsId, companyId: COMPANY_A, ownerId: 'owner-1', slug: 'company', name: '演示公司',
      revision: 1, state, createdAt: new Date(NOW), updatedAt: new Date(NOW),
    });

    const repo = makeRepo(db);
    const crmOnlyActor = makeActor('u-crm', ['relations:read', 'relations:write']);

    // Editing title with omitted orderIds or unchanged orderIds succeeds and preserves hidden order.id
    const res = await repo.execute(crmOnlyActor, wsId, {
      requestId: 'req-bg2-crm-1',
      command: {
        type: 'crm.opportunity.save',
        payload: {
          id: oppId,
          input: {
            customerId: c.id,
            title: '改名后商机',
            domain: 'garment',
            amount: '12000',
            currency: 'USD',
            expectedDate: '2026-12-31',
            ownerId: 'u-crm',
            note: '新备注',
          },
        },
      },
      expectedRevision: 1,
    });
    expect(res.workspace.revision).toBe(2);
    const saved = db.workspaces.get(wsId)!.state.crm.opportunities.find(o => o.id === oppId)!;
    expect(saved.title).toBe('改名后商机');
    expect(saved.orderIds).toEqual([order.id]);

    // Attempting to silently wipe hidden orderIds by sending [] still preserves hidden order.id
    await repo.execute(crmOnlyActor, wsId, {
      requestId: 'req-bg2-crm-2',
      command: {
        type: 'crm.opportunity.save',
        payload: {
          id: oppId,
          input: {
            customerId: c.id,
            title: '二次编辑',
            domain: 'garment',
            amount: '12000',
            currency: 'USD',
            expectedDate: '2026-12-31',
            ownerId: 'u-crm',
            note: '备注2',
            orderIds: [],
          },
        },
      },
      expectedRevision: 2,
    });
    expect(db.workspaces.get(wsId)!.state.crm.opportunities.find(o => o.id === oppId)!.orderIds).toEqual([order.id]);

    // Attempting to add a NEW orderId without orders:read fails (404 visibility gate even with stubbed authorize; and 403 with real authorize)
    await expect(repo.execute(crmOnlyActor, wsId, {
      requestId: 'req-bg2-crm-3',
      command: {
        type: 'crm.opportunity.save',
        payload: {
          id: oppId,
          input: {
            customerId: c.id,
            title: '越权挂单',
            domain: 'garment',
            amount: '12000',
            currency: 'USD',
            expectedDate: '2026-12-31',
            ownerId: 'u-crm',
            note: '',
            orderIds: [order.id, otherOrder.id],
          },
        },
      },
      expectedRevision: 3,
    })).rejects.toMatchObject({ status: 404 });
    expect(db.workspaces.get(wsId)!.state.crm.opportunities.find(o => o.id === oppId)!.orderIds).toEqual([order.id]);
  });

  it('BG2-02 (P1): decouples suppliers:read from canReadFabricCost across projectState, agentRead, fabricCostCalc, snapshot.save and quotation.costing.save', async () => {
    const db = new MemoryMistDatabase();
    const state = makeState('demo');
    const sup = state.market.suppliers[0];
    const secretSupplierName = '绝密印染织造厂X';
    sup.name = secretSupplierName;
    const stdId = 'fcs-bg2-1';
    state.platform.fabricCostMaterials = [{
      id: 'fcm-1', name: '棉', fiberKey: 'cotton', pricePerKg: 25, currency: 'CNY', updatedAt: NOW, updatedBy: '管理员',
    }];
    state.platform.fabricCostStandards = [{
      id: stdId,
      supplierId: sup.id,
      supplierName: secretSupplierName,
      version: 1,
      active: true,
      effectiveFrom: '2026-01-01',
      orderTiers: [{ id: 't1', label: '标准', minMeters: 0, maxMeters: null, processingAdjustment: 0, normalYieldFactor: 1.05 }],
      baseFeeMatrix: { primaryFiberThreshold: 50, primaryFiberKeys: ['cotton'], yarnCountTiers: [{ yarnCount: 40, highTierFee: 5, blendTierFee: 6 }] },
      weightRules: { baseMinGsm: 100, baseMaxGsm: 300, heavyTiers: [] },
      seriesAddons: [],
      specialBlendAddons: [],
      finishAddons: [],
      updatedAt: NOW,
      updatedBy: '管理员',
    }];
    state.platform.fabricCostSnapshots = [{
      id: 'snap-bg2-1',
      code: 'FC-2026-BG2',
      standardId: stdId,
      standardName: secretSupplierName,
      standardVersion: 1,
      supplierId: sup.id,
      input: {
        compositions: [{ fiberKey: 'cotton', ratioPercent: 100 }],
        yarnCount: 32,
        gsm: 180,
        widthCm: 150,
        orderMeters: 1000,
        finishAddonIds: [],
        supplierQuoteCny: 18.88,
      } as any,
      result: {
        standardId: stdId,
        standardName: secretSupplierName,
        standardVersion: 1,
        finalExFactoryPriceCny: 17.5,
        needsManualReview: false,
        reviewReasons: [],
        quoteComparison: { supplierQuoteCny: 18.88, diffCny: 1.38, diffPercent: 7.89 },
      } as any,
      createdAt: NOW,
      createdBy: '管理员',
      createdById: 'owner-1',
    }];
    state.events.unshift({
      id: 'ev-fc-bg2',
      entityType: 'pricing',
      entityId: stdId,
      actor: '管理员',
      at: NOW,
      text: `新增面料核价标准 ${secretSupplierName} V1`,
      fileIds: [],
    });

    // Quotation costingSnapshot with supplier metadata
    const q = state.market.quotations[0];
    q.costingSnapshots = [{
      id: 'qcs-bg2-1',
      quotationId: q.id,
      lineId: q.lines[0].id,
      modelVersion: 'v1',
      createdAt: NOW,
      actorId: 'owner-1',
      actor: '管理员',
      input: { mode: 'supplier', supplierId: sup.id, currency: q.currency, unit: q.lines[0].unit, supplierPrice: '10', method: 'markup', targetPercent: '20', basis: '依据', strategyBasis: '策略', fileIds: [] } as any,
      result: { cost: '10', approvalCost: '10', proposedPrice: '12' } as any,
      appliedPrice: false,
      target: { customerId: q.customerId, quoteCode: q.code, currency: q.currency, deliveryTerms: q.deliveryTerms, paymentTerms: q.paymentTerms, validUntil: q.validUntil, line: structuredClone(q.lines[0]) },
      supplier: { id: sup.id, name: secretSupplierName, code: sup.code },
      files: [],
    }];

    // Actor has sensitive:cost + pricing:admin + pricing:read + quotations:read + sensitive:profit, but NO suppliers:read!
    const noSupplierActor = makeActor('u-no-sup', ['sensitive:cost', 'pricing:admin', 'pricing:read', 'pricing:write', 'quotations:read', 'quotations:write', 'sensitive:profit', 'relations:read']);

    // 1. projectState strips supplier archive foreign key (supplierId) on fabricCostStandards/Snapshots and strips quotation costingSnapshots supplier metadata
    const projected = projectState(state, noSupplierActor, () => makeState('empty')).state;
    expect(projected.platform.fabricCostStandards?.[0]?.supplierId).toBeUndefined();
    expect(projected.platform.fabricCostSnapshots?.[0]?.supplierId).toBeUndefined();
    const projSnap = projected.market.quotations.find(x => x.id === q.id)?.costingSnapshots?.[0];
    expect(projSnap?.supplier).toBeNull();
    expect((projSnap?.input as any)?.supplierId).toBeUndefined();

    // 2. agentRead (agentGet) strips supplierId on fabric_cost_standard/snapshot and supplier metadata on quotation costingSnapshots
    const stdRead = agentGet(state, noSupplierActor, 'fabric_cost_standard', stdId);
    expect(stdRead.data.supplierId).toBeUndefined();
    const snapRead = agentGet(state, noSupplierActor, 'fabric_cost_snapshot', 'snap-bg2-1');
    expect(snapRead.data.supplierId).toBeUndefined();
    const quoteRead = agentGet(state, noSupplierActor, 'quotation', q.id);
    expect((quoteRead.data.costingSnapshots as any)[0].supplier).toBeNull();
    expect((quoteRead.data.costingSnapshots as any)[0].input.supplierId).toBeUndefined();

    // 3. fabricCostCalc rejects supplierId filter without suppliers:read and strips supplierId from returned standard
    const wsId = '88888888-8888-4888-8888-888888888882';
    db.companies.push({ id: COMPANY_A, name: '演示公司' });
    db.accounts.set('u-no-sup', { displayName: '核价员', status: 'active' });
    db.companyMembers.push({ companyId: COMPANY_A, userId: 'u-no-sup', status: 'active' });
    db.workspaces.set(wsId, { id: wsId, companyId: COMPANY_A, ownerId: 'owner-1', slug: 'company', name: '演示公司', revision: 1, state, createdAt: new Date(NOW), updatedAt: new Date(NOW) });
    const repo = makeRepo(db);
    await expect(repo.fabricCostCalc(noSupplierActor, wsId, {
      supplierId: sup.id,
      input: { compositions: [{ fiberKey: 'cotton', ratioPercent: 100 }], yarnCount: 32, gsm: 180, widthCm: 150, orderMeters: 1000, finishAddonIds: [] },
    })).rejects.toMatchObject({ status: 403 });

    const calcRes = await repo.fabricCostCalc(noSupplierActor, wsId, {
      standardId: stdId,
      input: { compositions: [{ fiberKey: 'cotton', ratioPercent: 100 }], yarnCount: 32, meterWeightGsm: 270, colorCount: 2, orderMeters: 1000, finishAddonIds: [], supplierQuoteCny: 20 },
    });
    expect((calcRes.standard as any).supplierId).toBeUndefined();

    // 4. market.quotation.costing.save rejects input.mode === 'supplier' without suppliers:read
    const draftQuote = { ...q, id: 'q-draft-bg2', status: 'Draft' as const, approval: null, convertedOrderId: null };
    state.market.quotations.push(draftQuote);
    const { quotationCostingTarget } = await import('../shared/mistQuotationCosting');
    const ctxNoSup: MistContext = {
      id: () => 'bg2-cs',
      actorId: 'u-no-sup',
      actorName: '核价员',
      now: NOW,
      can: scope => noSupplierActor.permissions.includes(scope as any),
    };
    expect(() => applyMistCommand(state, {
      type: 'market.quotation.costing.save',
      payload: {
        quotationId: draftQuote.id,
        lineId: draftQuote.lines[0].id,
        expectedTarget: quotationCostingTarget(draftQuote, draftQuote.lines[0]),
        applyPrice: false,
        input: {
          mode: 'supplier',
          supplierId: sup.id,
          currency: draftQuote.currency,
          unit: draftQuote.lines[0].unit,
          supplierPrice: '10',
          method: 'markup',
          targetPercent: '20',
          basis: '核价依据',
          strategyBasis: '策略依据',
          fileIds: [],
        },
      },
    } as MistCommand, ctxNoSup)).toThrow(/供应商查看权限/);
  });

  it('BG2-03 (P1): stripApprovalMarginDetails & projectReviewTask mask explicit trial net cost in quotation approval details when !sensitive:profit', () => {
    const state = makeState('demo');
    const q = state.market.quotations[0];
    q.lines[0].pricingTrialId = 'pt-secret-1';
    q.lines[0].cost = '8.1234';
    q.approval = {
      id: 'apr-bg2',
      requesterId: 'u-req',
      reviewerId: 'u-rev',
      reviewerIds: ['u-rev'],
      status: 'pending',
      submittedAt: NOW,
      fileIds: [],
      pricingTrialRefs: [{ lineId: q.lines[0].id, trialId: 'pt-secret-1', position: 1, unit: q.lines[0].unit }],
      details: [
        { label: '报价', value: q.code },
        { label: `${q.lines[0].name} / ${q.lines[0].style}`, value: `1000 件 × 12.00 = 12000.00; 成本 8.1234; 来源 自建` },
      ],
    };

    const stripped = stripApprovalMarginDetails(q.approval);
    expect(JSON.stringify(stripped)).not.toContain('8.1234');

    const reviewerNoProfit = makeActor('u-rev', ['quotations:read', 'quotations:approve', 'sensitive:cost', 'pricing:read']);
    const reviewTask = {
      id: 'apr-bg2',
      kind: 'quotation' as const,
      entityId: q.id,
      title: `报价 ${q.code}`,
      status: 'pending' as const,
      requesterId: 'u-req',
      reviewerId: 'u-rev',
      reviewerIds: ['u-rev'],
      submittedAt: NOW,
      details: q.approval.details,
      fileIds: [],
    };
    const projectedTask = projectReviewTask(state, reviewTask as any, reviewerNoProfit);
    expect(JSON.stringify(projectedTask.details)).not.toContain('8.1234');
  });

  it('BG2-04 (P1): maskCommandOutputText, maskSensitiveCommandInput, maskAdditionalSensitiveProposals and fabric.confirm redact supplier names without suppliers:read', () => {
    const noSupActor = makeActor('u-nosup', ['products:read', 'products:write', 'quotations:read']);
    expect(maskCommandOutputText(noSupActor, 'fabric.confirm', '确认寻样答复：采用 绝密织厂X ART-01')).not.toContain('绝密织厂X');
    expect(maskCommandOutputText(noSupActor, 'rfq.award', '询价 RFQ-001 定标 绝密织厂X：说明')).not.toContain('绝密织厂X');
    expect(maskCommandOutputText(noSupActor, 'fabric.confirm', '所选候选供应商「绝密织厂X」不可用（已冻结）')).not.toContain('绝密织厂X');

    const maskedIn = maskSensitiveCommandInput(noSupActor, 'market.quotation.costing.save', { input: { supplierId: 'sup-secret', mode: 'supplier' } });
    expect(JSON.stringify(maskedIn)).not.toContain('sup-secret');
    const maskedRfqIn = maskSensitiveCommandInput(noSupActor, 'rfq.invite', { id: 'rfq-1', supplierIds: ['sup-secret-1', 'sup-secret-2'], contact: '绝密联系人' });
    expect(JSON.stringify(maskedRfqIn)).not.toContain('sup-secret-1');
    expect(JSON.stringify(maskedRfqIn)).not.toContain('绝密联系人');
    const maskedOutRes = maskCommandOutputResult(noSupActor, 'rfq.award', { id: 'rfq-1', supplierId: 'sup-secret', supplierName: '绝密织厂X', contact: '绝密联系人' });
    expect(JSON.stringify(maskedOutRes)).not.toContain('sup-secret');
    expect(JSON.stringify(maskedOutRes)).not.toContain('绝密织厂X');
    expect(JSON.stringify(maskedOutRes)).not.toContain('绝密联系人');

    const state = makeState('demo');
    state.agentProposals = [{
      id: 'prop-bg2-sup',
      state: 'pending',
      actorId: 'u-other',
      actor: '他人',
      createdAt: NOW,
      summary: { title: '确认寻样答复：采用 绝密织厂X ART-01', detail: '所选候选供应商「绝密织厂X」' } as any,
      command: { type: 'fabric.answer', payload: { id: 'fab-1', candidates: [{ supplierId: 'sup-1', supplierName: '绝密织厂X', article: 'ART-01' }] } } as any,
    } as any];
    const proj = projectState(state, noSupActor, () => makeState('empty')).state;
    expect(JSON.stringify(proj.agentProposals)).not.toContain('绝密织厂X');
    expect(JSON.stringify(proj.agentProposals)).not.toContain('sup-1');

    // fabric.confirm itself does not expose supplier name in error/event when actor lacks suppliers:read
    const fab = state.fabrics[0];
    fab.confirmed = false;
    fab.cancelled = undefined;
    fab.candidates = [{ id: 'cand-bg2', supplierId: 'missing-sup', supplier: '绝密织厂X', article: 'ART-99', price: '', currency: 'CNY', moq: '', leadDays: '', note: '' }];
    const ctxNoSup: MistContext = { id: () => 'ev-1', actorId: 'u-nosup', actorName: '无供应商权', now: NOW, can: s => s !== 'suppliers:read' };
    expect(() => applyMistCommand(state, { type: 'fabric.confirm', payload: { id: fab.id, approved: true, candidateId: 'cand-bg2', note: 'ok' } } as MistCommand, ctxNoSup)).toThrow(/所选候选供应商已不存在/);
  });

  it('BG2-05 (P1): platform/route.ts re-verifies active platform admin inside write transactions and rejects suspended admins with 403', async () => {
    const companyId = '11111111-1111-4111-8111-111111111111';
    const auth = createAuthService();
    const adminUser = {
      id: 'plat-admin-bg2',
      platformRole: 'platform_admin',
      status: 'active',
      deletedAt: null,
      displayName: 'Platform Admin',
      email: 'plat@example.invalid',
      passwordHash: 'hash',
      metadata: {},
      companyMembers: [],
      roles: [],
    };
    let inTx = false;
    const db: any = {
      $queryRawUnsafe: vi.fn(async () => []),
      $executeRaw: vi.fn(async () => 0),
      systemConfig: { findUnique: vi.fn(async () => null) },
      company: {
        findUnique: vi.fn(async () => ({ id: companyId, slug: 'demo-co', name: 'Demo Co', status: 'active', settings: {} })),
        findFirst: vi.fn(async () => ({ id: companyId, slug: 'demo-co', name: 'Demo Co' })),
        update: vi.fn(async () => ({ id: companyId, name: 'Updated', status: 'active', plan: 'pro', seatLimit: 10 })),
      },
      companyMember: {
        count: vi.fn(async () => 0),
        findUnique: vi.fn(async () => null),
        upsert: vi.fn(async () => ({})),
      },
      userAccount: {
        findUnique: vi.fn(async ({ where }: any) => {
          if (where.id === adminUser.id) {
            // Simulate concurrent suspension happening right after requirePlatformAdmin and before tx runs!
            return { ...adminUser, status: inTx ? 'suspended' : 'active' };
          }
          return null;
        }),
        findFirst: vi.fn(async ({ where }: any) => {
          if (where?.id === adminUser.id) return { ...adminUser, status: inTx ? 'suspended' : 'active' };
          return { id: 'usr-target', displayName: 'Target', status: 'active', platformRole: null };
        }),
      },
      auditLog: { create: vi.fn(async () => ({})) },
      $transaction: vi.fn(async (fn: any) => {
        inTx = true;
        try { return await fn(db); } finally { inTx = false; }
      }),
    };
    const app = express();
    app.use(express.json());
    app.use('/api/platform', createPlatformRouter({ prisma: db }));
    const token = auth.signToken({
      userId: adminUser.id,
      email: adminUser.email,
      displayName: adminUser.displayName,
      roles: [],
      permissions: [],
      departmentIds: [],
      platformRole: 'platform_admin',
    });

    const patchRes = await request(app)
      .patch(`/api/platform/companies/${companyId}`)
      .set('Authorization', `Bearer ${token}`)
      .send({ name: 'New Name' });
    expect(patchRes.status).toBe(403);
    expect(patchRes.body.error).toBe('PLATFORM_ADMIN_INACTIVE');
    expect(db.company.update).not.toHaveBeenCalled();

    const addMemberRes = await request(app)
      .post(`/api/platform/companies/${companyId}/members`)
      .set('Authorization', `Bearer ${token}`)
      .send({ email: 'member@example.invalid' });
    expect(addMemberRes.status).toBe(403);
    expect(addMemberRes.body.error).toBe('PLATFORM_ADMIN_INACTIVE');
    expect(db.companyMember.upsert).not.toHaveBeenCalled();

    const mgmtRes = await request(app)
      .post(`/api/platform/companies/${companyId}/management-session`)
      .set('Authorization', `Bearer ${token}`);
    expect(mgmtRes.status).toBe(403);
    expect(mgmtRes.body.error).toBe('PLATFORM_ADMIN_INACTIVE');

    const inviteRes = await request(app)
      .post(`/api/platform/companies/${companyId}/invitations/usr-target`)
      .set('Authorization', `Bearer ${token}`);
    expect(inviteRes.status).toBe(403);
    expect(inviteRes.body.error).toBe('PLATFORM_ADMIN_INACTIVE');
  });

  it('BG2-06 (P1): erpReadKeys & shipmentReadKeys include periodCloses, fxRevaluations, claim/claimGoods, sourceInvoiceId, payments, productions, same-order lines & explicit shippingPlanId', () => {
    const state = makeState('demo');
    const cid = 'cred-bg2';
    const clmId = 'clm-bg2';
    const invId = state.invoices[0]?.id || 'inv-bg2';
    state.platform.credits.push({ id: cid, code: 'CN-1', claimId: clmId, sourceInvoiceId: invId, customerId: state.customers[0].id, amount: 100, currency: 'USD', createdAt: NOW } as any);
    state.platform.claimGoods.push({ id: 'cg-bg2', claimId: clmId } as any);
    state.platform.creditApplications.push({ id: 'ca-bg2', creditId: cid, paymentId: 'pay-bg2', amount: 10, at: NOW, actor: '财务' } as any);

    const refundKeys = erpReadKeys(state, { type: 'platform.credit.refund', payload: { creditId: cid, amount: 10, date: '2026-12-29', reference: 'REF' } } as any).map(k => k.join('/'));
    expect(refundKeys).toContain('k:periodCloses');
    expect(refundKeys).toContain('k:fxRevaluations');
    expect(refundKeys).toContain(`k:platform/k:claims/i:${clmId}`);
    expect(refundKeys).toContain('k:platform/k:claimGoods/i:cg-bg2');
    expect(refundKeys).toContain(`k:invoices/i:${invId}`);
    expect(refundKeys).toContain('k:payments/i:pay-bg2');

    const po = state.fulfillment.purchases[0];
    const prod = state.productions.find(p => p.sourcePurchaseId === po.id || p.lineId === po.lineId);
    const sendWhKeys = shipmentReadKeys(state, { type: 'fulfillment.procurement.sendWarehouse', payload: { id: po.id } } as any).map(k => k.join('/'));
    if (prod) expect(sendWhKeys).toContain(`k:productions/i:${prod.id}`);

    // Malformed lines in shipments.save must not throw in shipmentReadKeys
    expect(shipmentReadKeys(state, { type: 'fulfillment.shipments.save', payload: { lines: [null] } } as any)).toEqual([['k:market', 'k:relations'], ['k:fulfillment', 'k:warehouses'], ['k:platform', 'k:risks']]);
    const shp = state.fulfillment.shipments[0];
    state.invoices.push({ id: 'inv-dom-bg-a3', code: 'DVI-BG-A3', orderId: 'other-order', domesticShipmentId: shp.id, customer: '客户', currency: 'CNY', amount: 100, open: 100, due: '2026-12-31', issuedAt: '2026-12-29' } as any);
    const saveShpKeys = shipmentReadKeys(state, { type: 'fulfillment.shipments.save', payload: { id: shp.id, shippingPlanId: 'sp-explicit', lines: [] } } as any).map(k => k.join('/'));
    expect(saveShpKeys).toContain('k:fulfillment/k:shippingPlans/i:sp-explicit');
    // Editing an existing shipment with lines removed still includes oldShipment lines' orderId & domesticShipmentId invoice
    expect(saveShpKeys).toContain(`k:orders/i:${shp.lines[0].orderId}`);
    expect(saveShpKeys).toContain('k:invoices/i:inv-dom-bg-a3');
  });

  it('BG2-07 (P1): malformed [null] array items throw VALIDATION (400) instead of uncaught TypeError across all 6 command handlers', () => {
    const state = makeState('demo');
    const ctx: MistContext = { id: () => 'bg2-mal', actorId: 'owner-1', actorName: '管理员', now: NOW, can: () => true };

    // 1. finance.importReceipts
    expect(() => applyMistCommand(state, { type: 'finance.importReceipts', payload: { receipts: [null] } } as any, ctx)).toThrow(/到账流水明细格式无效/);

    // 2. finance.reconcile
    expect(() => applyMistCommand(state, { type: 'finance.reconcile', payload: { receiptId: state.receipts[0]?.id || 'r1', lines: [null] } } as any, ctx)).toThrow(/核销明细格式无效/);

    // 3. fulfillment.procurement.saveBatch
    const sup = state.market.suppliers[0];
    expect(() => applyMistCommand(state, {
      type: 'fulfillment.procurement.saveBatch',
      payload: { kind: 'material', supplierId: sup.id, currency: 'CNY', due: '2027-01-10', terms: 'TT', destination: '仓库', note: '', fileIds: [], items: [null, null] },
    } as any, ctx)).toThrow(/合并采购明细格式无效/);

    // 4. fulfillment.shipments.save
    expect(() => applyMistCommand(state, { type: 'fulfillment.shipments.save', payload: { lines: [null] } } as any, ctx)).toThrow(/出运明细格式无效/);

    // 5. fulfillment.shipments.pack
    const shp = state.fulfillment.shipments[0];
    shp.state = 'preparing';
    delete shp.handoff;
    state.fulfillment.documents = state.fulfillment.documents.filter(d => d.shipmentId !== shp.id);
    state.fulfillment.customs = state.fulfillment.customs.filter(c => c.shipmentId !== shp.id);
    expect(() => applyMistCommand(state, { type: 'fulfillment.shipments.pack', payload: { id: shp.id, lines: [null] } } as any, ctx)).toThrow(/装箱明细格式无效/);

    // 6. fulfillment.qc.report
    const qcTask = state.fulfillment.qcTasks.find(t => t.source.kind === 'version') || state.fulfillment.qcTasks[0];
    if (qcTask) {
      qcTask.assigneeId = 'owner-1';
      qcTask.assignee = '管理员';
      if (qcTask.source.kind === 'version') {
        const ver = state.versions.find(v => v.id === (qcTask.source as any).versionId);
        if (ver) { ver.confirmations = []; delete ver.archivedAt; delete ver.qc; }
      }
      expect(() => applyMistCommand(state, {
        type: 'fulfillment.qc.report',
        payload: { id: qcTask.id, domain: qcTask.domain, result: 'pass', reviewedAt: NOW, opinion: 'ok', report: 'R-1', measurements: [null], fileIds: [] },
      } as any, ctx)).toThrow(/测量点格式无效/);
    }
  });

  it('BG2-08 (P2): create/append-only JSONB caps enforce LIMIT_EXCEEDED without blocking edits', () => {
    const state = makeState('demo');
    const ctx: MistContext = { id: () => 'bg2-cap', actorId: 'owner-1', actorName: '管理员', now: NOW, can: () => true };

    // pricingParams cap (2000)
    state.platform.pricingParams = Array.from({ length: 2000 }, (_, i) => ({
      id: `pp-${i}`, family: 'garment' as const, version: i + 1, profitMargin: 15, commissionRate: 2,
      effectiveFrom: '2026-01-01', reason: 'seed', createdAt: NOW, createdBy: '管理员', createdById: 'owner-1',
    }));
    expect(() => applyMistCommand(state, {
      type: 'platform.pricingParams.set',
      payload: { family: 'garment', profitMargin: 15, commissionRate: 2, effectiveFrom: '2026-12-30', reason: 'test' },
    } as MistCommand, ctx)).toThrow(/上限/);

    // fabricCostMaterials cap (2000) blocks create but allows editing existing!
    state.platform.fabricCostMaterials = Array.from({ length: 2000 }, (_, i) => ({
      id: `fcm-${i}`, name: `原料${i}`, fiberKey: `fiber_${i}`, pricePerKg: 20, currency: 'CNY' as const, updatedAt: NOW, updatedBy: '管理员',
    }));
    expect(() => applyMistCommand(state, {
      type: 'platform.fabricCost.material.save',
      payload: { name: '新原料', fiberKey: 'new_fiber', pricePerKg: 30 },
    } as MistCommand, ctx)).toThrow(/上限/);
    const editMat = applyMistCommand(state, {
      type: 'platform.fabricCost.material.save',
      payload: { id: 'fcm-0', name: '改名原料0', fiberKey: 'fiber_0', pricePerKg: 22 },
    } as MistCommand, ctx);
    expect(editMat.result.id).toBe('fcm-0');

    // fulfillment.purchases cap (20000) blocks create while allowing draft edit!
    const existingDraft = { ...state.fulfillment.purchases[0], id: 'po-draft-cap', state: 'draft' as const };
    state.fulfillment.purchases = [existingDraft, ...Array.from({ length: 19999 }, (_, i) => ({ ...state.fulfillment.purchases[0], id: `po-pad-${i}` }))];
    expect(() => applyMistCommand(state, {
      type: 'fulfillment.procurement.save',
      payload: {
        orderId: existingDraft.orderId, lineId: existingDraft.lineId, kind: existingDraft.kind,
        supplierId: existingDraft.supplierId, description: '新采购', quantity: 10, unit: existingDraft.unit,
        price: 5, currency: existingDraft.currency, due: '2027-01-10', terms: 'TT', destination: '仓库', note: '', fileIds: [],
      },
    } as MistCommand, ctx)).toThrow(/上限/);
  });
});
