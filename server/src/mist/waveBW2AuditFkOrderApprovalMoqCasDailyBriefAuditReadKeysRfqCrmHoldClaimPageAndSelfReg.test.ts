import { describe, expect, it, vi } from 'vitest';
import { setCompanyAccountAccess } from '../admin/companyAccountLifecycle';
import { createOrderMainApprovalService } from '../orders/orderMainApprovalService';
import { createMoqConfigService } from '../moq/moqConfigService';
import { buildDailyBriefFacts } from './dailyBrief';
import { projectAgentAudit } from './agentAuditRead';
import { erpReadKeys } from './repository';
import { createMistState, type MistContext } from '../shared/mistWorkspace';
import { applyRfqCommand } from '../shared/mistSourcing';
import { applyOrderCostCommand } from '../shared/mistOrderCost';
import { applyCrmCommand } from '../shared/mistCrm';
import { applySampleRequestCommand } from '../shared/mistSampleRequests';
import { claimPage } from '../claims/claimVisibility';
import { SYSTEM_AUDIT_ACTOR } from '../audit/routeAudit';

function makeCtx(): MistContext {
  let seq = 0;
  return {
    id: () => `bw2-id-${++seq}`,
    now: '2026-10-20T09:00:00.000Z',
    actorId: 'u-1',
    actorName: 'Sales Sim',
    can: () => true,
    accounts: [
      { id: 'u-1', name: 'Sales Sim', active: true },
      { id: 'u-2', name: 'Manager Sim', active: true },
    ],
  };
}

describe('Wave BW2 — Admin Audit FK & TOCTOU, OrderApproval decision/CAS, MOQ CAS 409, DailyBrief scope, AgentAuditRead composite scopes, erpReadKeys, RFQ/Cost/CRM/Sample hold-archive guards & ClaimPage bounds', () => {
  it('BW2-01, BW2-02 & BW2-03: setCompanyAccountAccess resolves sentinel actorId & re-verifies platform actor, orderMainApprovalService rejects invalid decision, and moqConfigService CAS returns 409', async () => {
    const auditCreates: any[] = [];
    const mockLifecycleTx: any = {
      $queryRaw: vi.fn(async () => []),
      companyMember: {
        findUnique: vi.fn(async ({ where }: any) => {
          const uid = where?.companyId_userId?.userId;
          if (uid === 'u-target') {
            return {
              id: 'cm-1',
              status: 'suspended',
              company: { id: '00000000-0000-4000-8000-000000000001', status: 'active', seatLimit: 10 },
              user: { id: 'u-target', status: 'active', deletedAt: null, metadata: {} },
            };
          }
          return {
            id: 'cm-actor',
            status: 'active',
            user: { id: uid, status: 'active', deletedAt: null },
          };
        }),
        count: vi.fn(async () => 2),
        update: vi.fn(async () => ({})),
      },
      employeeProfile: { findFirst: vi.fn(async () => null) },
      userAccount: {
        findUnique: vi.fn(async ({ where }: any) => {
          if (where.id === 'u-plat-suspended') {
            return { id: 'u-plat-suspended', status: 'disabled', deletedAt: null, platformRole: 'platform_admin' };
          }
          return { id: where.id, status: 'active', deletedAt: null, platformRole: 'platform_admin' };
        }),
        update: vi.fn(async () => ({})),
      },
      auditLog: { create: vi.fn(async (args: any) => { auditCreates.push(args); return args; }) },
    };
    const mockLifecyclePrisma: any = { $transaction: async (fn: any) => fn(mockLifecycleTx) };

    await expect(
      setCompanyAccountAccess(mockLifecyclePrisma, {
        companyId: '00000000-0000-4000-8000-000000000001',
        userId: 'u-target',
        actorId: 'u-plat-suspended',
        enabled: true,
        isPlatformCompany: true,
      }),
    ).rejects.toMatchObject({ statusCode: 403, code: 'FORBIDDEN' });

    await setCompanyAccountAccess(mockLifecyclePrisma, {
      companyId: '00000000-0000-4000-8000-000000000001',
      userId: 'u-target',
      actorId: 'api',
      enabled: true,
      isPlatformCompany: false,
    });
    expect(auditCreates[0].data.actorId).toBe(SYSTEM_AUDIT_ACTOR);
    expect(auditCreates[0].data.detail.unknownActorClaim).toBe('api');

    const orderApprovalSvc = createOrderMainApprovalService({} as any);
    await expect(
      orderApprovalSvc.decide({
        approvalId: 'apr-1',
        actorId: 'u-1',
        decision: 'cancelled' as any,
      }),
    ).rejects.toMatchObject({ statusCode: 400, code: 'VALIDATION_FAILED' });

    const moqTx: any = {
      $queryRaw: vi.fn(async () => []),
      moqThresholdConfig: {
        findFirst: vi.fn(async () => ({ id: 'moq-cur', fabricDefaultMoq: 500, garmentDefaultMoq: 300, capsuleMoq: 100 })),
        updateMany: vi.fn(async () => ({ count: 0 })),
      },
    };
    const moqSvc = createMoqConfigService({
      prisma: { $transaction: async (fn: any) => fn(moqTx) } as any,
    });
    await expect(
      moqSvc.updateConfig(
        { userId: 'u-admin', permissions: ['settings:moq:write'] },
        { fabricDefaultMoq: 600, garmentDefaultMoq: 300, capsuleMoq: 100, changeReason: '年度阈值调整' },
      ),
    ).rejects.toMatchObject({ statusCode: 409, code: 'MOQ_UPDATE_FAILED' });
  });

  it('BW2-04 & BW2-05: buildDailyBriefFacts isolates module :read / private proposals / email accounts / read-only pool tasks, and projectAgentAudit enforces composite vouchers:read & extraScopes', () => {
    const state = createMistState(makeCtx(), 'Sim Co');
    state.orders = [{ id: 'ord-1', code: 'SO-001', customer: 'Harbor Sim', state: '生产中' } as any];
    state.invoices.push({ id: 'inv-1', code: 'INV-001', customer: 'Harbor Sim', open: 500, due: '2026-10-01', status: 'confirmed' } as any);
    (state.agentProposals ||= []).push({ id: 'prop-other', ownerId: 'u-other', state: 'pending', summary: ['他人的提案'] } as any);
    state.email.accounts.push({ id: 'acc-priv', ownerId: 'u-other', memberIds: [] } as any);
    state.email.messages.push({ id: 'msg-priv', accountId: 'acc-priv', folder: 'inbox', read: false, subject: 'Secret PO' } as any);
    state.tasks.push({ id: 'task-pool-ro', title: '只读池任务', due: '2026-10-01', done: false, kind: 'order-pool', permission: 'orders:read', assigneeIds: [] } as any);

    const factsAiOnly = buildDailyBriefFacts(
      { id: 'ws-1', name: 'Sim Co', revision: 1, state } as any,
      { userId: 'u-me', roles: [], permissions: ['ai:chat', 'emails:read', 'orders:read'] } as any,
      '2026-10-20',
      'zh-CN',
    );
    expect(factsAiOnly.counts.overdueReceivables).toBe(0);
    expect(factsAiOnly.counts.pendingProposals).toBe(0);
    expect(factsAiOnly.counts.unreadEmails).toBe(0);
    expect(factsAiOnly.counts.overdueTasks).toBe(0);
    expect(factsAiOnly.counts.activeOrders).toBe(1);

    const baseState = createMistState(makeCtx(), 'Sim Co');
    baseState.receipts.push({ id: 'rcp-1', code: 'RCP-001', amount: 1000, remaining: 1000, currency: 'USD' } as any);
    const detailNoVoucher = projectAgentAudit(
      {
        id: 'aud-1',
        at: '2026-10-20T09:00:00.000Z',
        revision: 2,
        actor: { id: 'u-me', name: 'Sales Sim', kind: 'user' },
        command: { type: 'finance.receipt.register', payload: { id: 'rcp-1', amount: 1000 } },
        changes: [{ path: ['k:receipts', 'i:rcp-1'], operation: 'add', after: baseState.receipts[0] }],
      } as any,
      {
        actor: { userId: 'u-me', roles: [], permissions: ['invoices:read'] } as any,
        current: baseState,
        visible: baseState,
        project: s => s,
        permission: () => 'invoices:write',
        unrestricted: false,
        offset: 0,
        limit: 50,
        includeCommand: true,
      },
    );
    expect(detailNoVoucher.commandAvailable).toBe(false);
    expect(detailNoVoucher.targets).toEqual([]);
  });

  it('BW2-06..09: erpReadKeys covers email.bulk/team.nudge while keeping calendar.save create empty, RFQ/OrderCost/CRM/SampleRequest block archived/held relations without pre-mutation, and claimPage clamps bounds', () => {
    const state = createMistState(makeCtx(), 'Sim Co');
    state.email.messages.push({ id: 'em-1', accountId: 'ea-1', folder: 'inbox', links: [] } as any);
    expect(erpReadKeys(state, { type: 'email.bulk', payload: { ids: ['em-1'], action: 'link', link: { kind: 'order', id: 'ord-1' } } } as any)).toEqual(
      expect.arrayContaining([
        ['k:email', 'k:messages', 'i:em-1', 'k:links'],
        ['k:email', 'k:accounts', 'i:ea-1', 'k:ownerId'],
        ['k:email', 'k:accounts', 'i:ea-1', 'k:memberIds'],
        ['k:orders', 'i:ord-1'],
      ]),
    );
    expect(erpReadKeys(state, { type: 'team.nudge', payload: { target: { view: 'orders/detail', id: 'ord-9' } } } as any)).toEqual([
      ['k:tasks'],
      ['k:members'],
      ['k:orders', 'i:ord-9'],
    ]);
    expect(erpReadKeys(state, { type: 'calendar.save', payload: { title: 'New Event' } } as any)).toEqual([]);

    const ctx = makeCtx();
    const s1 = createMistState(makeCtx(), 'Sim Co');
    (s1 as any).rfqs = undefined;
    s1.market.suppliers.push({ id: 'sup-arch', code: 'SUP-01', name: 'Archived Mill', status: 'active' } as any);
    s1.market.suppliers.push({ id: 'sup-ok', code: 'SUP-02', name: 'Active Mill', status: 'active' } as any);
    s1.market.relations.push({ id: 'rel-sup-arch', supplierId: 'sup-arch', category: 'Supplier', status: 'archived' } as any);
    s1.devs.push({ id: 'dev-1', code: 'DEV-01', name: ' Jacket', stage: 1, values: {} } as any);
    expect(() =>
      applyRfqCommand(
        s1,
        {
          type: 'rfq.save',
          payload: {
            input: {
              devId: 'dev-1',
              kind: 'material',
              description: ' Cotton Twill',
              quantity: 100,
              unit: '米',
              currency: 'CNY',
              due: '2026-11-10',
              deadline: '2026-10-25',
              destination: 'Warehouse A',
              supplierIds: ['sup-arch', 'sup-ok'],
            },
          },
        } as any,
        ctx,
      ),
    ).toThrow(/已归档/);
    expect((s1 as any).rfqs).toBeUndefined();

    const s2 = createMistState(makeCtx(), 'Sim Co');
    (s2 as any).payables = undefined;
    s2.orders.push({ id: 'ord-c1', code: 'SO-C1', state: '生产中' } as any);
    (s2 as any).orderCosts = {
      expenses: [{ id: 'exp-1', code: 'EXP-01', category: 'freight', date: '2026-10-15', currency: 'CNY', amount: 500, ref: 'INV-EXP-1', shares: [{ orderId: 'ord-c1', orderCode: 'SO-C1', basisValue: 1, amount: 500 }] }],
    };
    s2.market.suppliers.push({ id: 'sup-arch', code: 'SUP-01', name: 'Archived Forwarder', status: 'active' } as any);
    s2.market.relations.push({ id: 'rel-sup-arch', supplierId: 'sup-arch', category: 'Supplier', status: 'archived' } as any);
    expect(() =>
      applyOrderCostCommand(s2, { type: 'cost.expense.payable', payload: { id: 'exp-1', supplierId: 'sup-arch', due: '2026-11-01' } } as any, ctx),
    ).toThrow(/已归档/);
    expect((s2 as any).payables).toBeUndefined();

    const s3 = createMistState(makeCtx(), 'Sim Co');
    (s3 as any).sampleRequests = undefined;
    s3.customers.push({ id: 'cust-held', name: 'Held Buyer', code: 'C-01' } as any);
    s3.market.relations.push({ id: 'rel-c-held', customerId: 'cust-held', category: 'Customer', status: 'active', hold: { reason: '逾期风控冻结', at: '2026-10-10T00:00:00.000Z', by: 'Admin' } } as any);
    const createdOpp = applyCrmCommand(
      s3,
      {
        type: 'crm.opportunity.save',
        payload: {
          input: {
            customerId: 'cust-held',
            title: 'SS27 Capsule',
            domain: 'garment',
            amount: '10000',
            currency: 'USD',
            expectedDate: '2026-12-01',
            ownerId: 'u-1',
            note: '',
          },
        },
      },
      ctx,
    );
    expect(() =>
      applyCrmCommand(s3, { type: 'crm.opportunity.stage', payload: { id: createdOpp.id, stage: 'won', note: '成交' } }, ctx),
    ).toThrow(/冻结/);
    expect(() =>
      applyCrmCommand(
        s3,
        {
          type: 'crm.followUp.save',
          payload: { customerId: 'cust-held', method: 'call', content: '跟进', at: '2026-10-20T08:00:00.000Z', nextDate: '', link: ['bad'] as any },
        },
        ctx,
      ),
    ).toThrow(/格式无效/);
    expect(() =>
      applySampleRequestCommand(
        s3,
        {
          type: 'sample.request.save',
          payload: {
            customerId: 'cust-held',
            description: 'Swatch Book',
            quantity: 2,
            unit: '件',
            recipient: 'Buyer Sim',
            address: '100 Harbor Rd',
            neededBy: '2026-10-28',
          },
        } as any,
        ctx,
      ),
    ).toThrow(/冻结/);
    expect((s3 as any).sampleRequests).toBeUndefined();

    expect(claimPage({ limit: '50', offset: '200' })).toEqual({ limit: 50, offset: 200 });
    expect(() => claimPage(null as any)).toThrow(/分页参数格式无效/);
    expect(() => claimPage({ offset: 100_001 })).toThrow(/offset/);
    expect(() => claimPage({ limit: '' })).toThrow(/limit/);
  });
});
