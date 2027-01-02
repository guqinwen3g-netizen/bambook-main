import { describe, expect, it, vi } from 'vitest';
import type { TokenPayload } from '../auth/service';
import { SYSTEM_ROLE_IDS } from '../_shared/rolePermissionMatrix';
import { companyWideActor, isGlobalOrgAdmin } from './companyLibrary';
import { createMistState, applyMistCommand, type MistContext, type MistState } from '../shared/mistWorkspace';
import { applyCrmCommand } from '../shared/mistCrm';
import { applyOrderGovernanceCommand } from '../shared/mistOrderGovernance';
import { applyMarketCommand } from '../shared/mistMarket';
import { applyFulfillmentCommand } from '../shared/mistFulfillment';
import { projectState } from './access';
import { agentQuery } from './agentRead';
import { createRelationServiceV2 } from '../relations/relationServiceV2';
import { computeNetOpenReceivables, createCreditService } from '../credit/creditService';
import { runWithCompanyContext } from '../auth/requestCompanyContext';
import { evaluateLcGateForOrder } from '../customs/lcGate';
import { createHRRouter } from '../hr/route';
import { createAdminRouter } from '../admin/route';
import { createAuthService } from '../auth/service';
import { MistRepository } from './repository';
import fs from 'node:fs';
import path from 'node:path';

const makeActor = (overrides: Partial<TokenPayload> & Record<string, any> = {}): TokenPayload => ({
  userId: 'u-1',
  username: 'tester',
  displayName: '测试员',
  companyId: 'co-1',
  roles: [],
  roleIds: [],
  permissions: [],
  authorizationLoaded: true,
  ...overrides,
} as any);

const makeCtx = (overrides: Partial<MistContext> = {}): MistContext => {
  let seq = 0;
  return {
    id: () => `cj2-${++seq}`,
    now: '2026-12-31T02:00:00Z',
    actorName: '顾言',
    actorId: 'u-1',
    can: () => true,
    members: [{ userId: 'u-1', name: '顾言' }],
    ...overrides,
  } as any;
};

const emptyState = (): MistState => createMistState(makeCtx(), 'empty');

async function invokeExpressRoute(
  router: any,
  method: 'get' | 'post' | 'put' | 'patch' | 'delete',
  url: string,
  reqOverrides: Record<string, any> = {},
): Promise<{ status: number; body: any }> {
  return new Promise((resolve, reject) => {
    let status = 200;
    let settled = false;
    const finish = (body: any) => {
      if (settled) return;
      settled = true;
      resolve({ status, body });
    };
    const req: any = {
      method: method.toUpperCase(),
      url,
      originalUrl: url,
      path: url.split('?')[0],
      headers: {},
      query: {},
      params: {},
      body: {},
      ip: '127.0.0.1',
      ...reqOverrides,
    };
    const res: any = {
      headersSent: false,
      status(code: number) {
        status = code;
        return this;
      },
      json(payload: any) {
        this.headersSent = true;
        finish(payload);
        return this;
      },
      send(payload: any) {
        this.headersSent = true;
        finish(payload);
        return this;
      },
      setHeader() { return this; },
      getHeader() { return undefined; },
    };
    router.handle(req, res, (err?: any) => {
      if (err) {
        if (!settled) reject(err);
      } else if (!settled) {
        finish(undefined);
      }
    });
  });
}

describe('Wave CJ2 Backend 0-DDL Hardening (CJ2-01..CJ2-10)', () => {
  it('CJ2-01: excludes finance/QC/logistics from org admin and enforces tenant suffix, platformOnly, authorizationLoaded, and permissionCeiling', async () => {
    expect(isGlobalOrgAdmin(makeActor({ roleIds: [SYSTEM_ROLE_IDS.FINANCE] }))).toBe(false);
    expect(isGlobalOrgAdmin(makeActor({ roleIds: [SYSTEM_ROLE_IDS.QC] }))).toBe(false);
    expect(isGlobalOrgAdmin(makeActor({ roleIds: [SYSTEM_ROLE_IDS.LOGISTICS] }))).toBe(false);
    expect(isGlobalOrgAdmin(makeActor({ roles: ['owner'], platformOnly: true }))).toBe(false);
    expect(isGlobalOrgAdmin(makeActor({ roles: ['owner'], authorizationLoaded: false }))).toBe(false);
    expect(isGlobalOrgAdmin(makeActor({ roles: ['owner'], companyId: null }))).toBe(false);
    expect(isGlobalOrgAdmin(makeActor({ roles: ['owner'], companyId: '   ' }))).toBe(false);
    expect(isGlobalOrgAdmin(makeActor({ roles: ['owner'], permissionCeiling: ['hr:read'] }))).toBe(false);
    expect(isGlobalOrgAdmin(makeActor({ roles: [`${SYSTEM_ROLE_IDS.SUPER_ADMIN}@co-other`], companyId: 'co-1' }))).toBe(false);
    expect(isGlobalOrgAdmin(makeActor({ roles: [`${SYSTEM_ROLE_IDS.SUPER_ADMIN}@co-1`], companyId: 'co-1' }))).toBe(true);
    expect(companyWideActor(makeActor({ roleIds: [`${SYSTEM_ROLE_IDS.FINANCE}@co-other`], companyId: 'co-1' }))).toBe(false);
    expect(companyWideActor(makeActor({ roleIds: [`${SYSTEM_ROLE_IDS.FINANCE}@co-1`], companyId: 'co-1' }))).toBe(true);

    const prismaStub: any = { department: { findMany: vi.fn(async () => []) } };
    const hrRouter = createHRRouter({ prisma: prismaStub, requireAuth: false });
    const financeActor = makeActor({ roleIds: [SYSTEM_ROLE_IDS.FINANCE], permissions: ['hr:write'] });
    const token = createAuthService().signToken(financeActor);
    const financeRes = await invokeExpressRoute(hrRouter, 'post', '/departments', {
      headers: { authorization: `Bearer ${token}` },
      actor: financeActor,
      body: { name: '非法部门' },
    });
    expect(financeRes.status).toBe(403);
  });

  it('CJ2-02: actorIsOwner rejects platformOnly, blank/null companyId, restricted ceiling, unloaded auth, and cross-tenant @companyId suffix', async () => {
    const prismaStub: any = {
      role: { findMany: vi.fn(async () => []), findFirst: vi.fn(async () => null) },
    };
    const adminRouter = createAdminRouter({ prisma: prismaStub, requireAuth: false } as any);
    const badActors = [
      makeActor({ roles: ['owner'], platformOnly: true }),
      makeActor({ roles: ['owner'], actorKind: 'agent' } as any),
      makeActor({ roles: ['owner@co-1'], companyId: null }),
      makeActor({ roles: ['owner'], companyId: '' }),
      makeActor({ roles: ['owner'], authorizationLoaded: false }),
      makeActor({ roles: ['owner'], permissionCeiling: ['users:write'] }),
      makeActor({ roles: [`${SYSTEM_ROLE_IDS.SUPER_ADMIN}@co-other`], companyId: 'co-1' }),
    ];
    for (const actor of badActors) {
      const res = await invokeExpressRoute(adminRouter, 'post', '/roles', {
        actor,
        body: { name: '越权自定义岗位', permissions: [] },
      });
      expect(res.status).toBe(403);
    }
    const platformCtxRes = await runWithCompanyContext(null, () => invokeExpressRoute(adminRouter, 'post', '/roles', {
      actor: makeActor({ roles: ['owner'], companyId: 'co-1' }),
      body: { name: '空ALS租户越权岗位', permissions: [] },
    }));
    expect(platformCtxRes.status).toBe(403);
  });

  it('CJ2-03: relationServiceV2 enforces per-module scopes in get360View and uses bounded groupBy/scope in getSalesFunnel', async () => {
    const orderFind = vi.fn(async () => [{ id: 'o-1', code: 'SO-1', quoteAmount: 1000 }]);
    const invoiceFind = vi.fn(async () => [{ id: 'i-1', type: 'Receivable', amount: 500 }]);
    const invoiceAgg = vi.fn(async () => ({ _count: { _all: 1 }, _sum: { amount: 500 } }));
    const paymentFind = vi.fn(async () => [{ voucherNumber: 'PV-1', type: 'Receipt', amount: 200 }]);
    const paymentAgg = vi.fn(async () => ({ _count: { _all: 1 }, _sum: { amount: 200 } }));
    const relGroupBy = vi.fn(async () => [{ stage: 'Lead', _count: { _all: 3 } }]);

    const baseStub: Record<string, any> = {
      relation: {
        findFirst: vi.fn(async ({ where }: any) => {
          if (where.id === 'rel-sup') {
            return { id: 'rel-sup', category: 'Supplier', name: '秘密工厂', contacts: [], creditLimits: [], followUpRecords: [], opportunities: [], customerTiers: [], factoryProfile: { id: 'fp-1' } };
          }
          return {
            id: 'rel-cust', category: 'Customer', name: '海蓝客户', ownerId: 'u-1', salesRepIds: ['u-1'],
            contacts: [{ id: 'ct-1', name: 'Alice' }],
            creditLimits: [],
            followUpRecords: [{ id: 'fu-1', nextFollowUpAt: '2026-01-01T00:00:00Z' }],
            opportunities: [{ id: 'op-1', stage: 'Proposal' }],
            customerTiers: [],
            factoryProfile: { id: 'fp-1' },
          };
        }),
        findUnique: vi.fn(async () => ({ id: 'rel-cust', ownerId: 'u-1', salesRepIds: ['u-1'] })),
        groupBy: relGroupBy,
      },
      order: { findMany: orderFind },
      invoice: { findMany: invoiceFind, aggregate: invoiceAgg },
      paymentVoucher: { findMany: paymentFind, aggregate: paymentAgg },
      companyMember: { findFirst: vi.fn(async () => ({ companyId: 'co-1', userId: 'u-1', status: 'active' })), findMany: vi.fn(async () => []) },
      userAccount: {
        findMany: vi.fn(async () => []),
        findUnique: vi.fn(async () => ({
          id: 'u-1',
          status: 'active',
          deletedAt: null,
          roles: [{ roleId: SYSTEM_ROLE_IDS.SALES, departmentId: null, role: { id: SYSTEM_ROLE_IDS.SALES, name: '业务员', permissions: [] } }],
        })),
      },
      userRole: {
        findMany: vi.fn(async () => [{ roleId: SYSTEM_ROLE_IDS.SALES, departmentId: null, role: { id: SYSTEM_ROLE_IDS.SALES, name: '业务员', permissions: [] } }]),
      },
    };
    const prismaStub: any = new Proxy(baseStub, {
      get(target, prop: string) {
        if (prop in target) return target[prop];
        if (prop === '$transaction' || prop === 'then') return undefined;
        return {
          findMany: vi.fn(async () => []),
          findFirst: vi.fn(async () => null),
          findUnique: vi.fn(async () => null),
          count: vi.fn(async () => 0),
        };
      },
    });
    const svc = createRelationServiceV2(prismaStub);

    const limitedActor = makeActor({ permissions: ['relations:read'], roles: ['sales'], roleIds: [SYSTEM_ROLE_IDS.SALES] });
    const supDenied = await svc.get360View(limitedActor, 'rel-sup');
    expect(supDenied.ok).toBe(false);
    expect(supDenied.error?.code).toBe('FORBIDDEN');

    const custLimited = await svc.get360View(limitedActor, 'rel-cust');
    expect(custLimited.ok).toBe(true);
    expect(orderFind).not.toHaveBeenCalled();
    expect(invoiceFind).not.toHaveBeenCalled();
    expect(paymentFind).not.toHaveBeenCalled();
    expect(custLimited.data.orders).toEqual([]);
    expect(custLimited.data.invoices).toEqual([]);
    expect(custLimited.data.payments).toEqual([]);
    expect(custLimited.data.recentFollowUps).toEqual([]);
    expect(custLimited.data.recentOpportunities).toEqual([]);
    expect(custLimited.data.factoryProfile).toBeNull();
    expect(custLimited.data.summary.orderCount).toBeNull();
    expect(custLimited.data.summary.arTotal).toBeNull();
    expect(custLimited.data.summary.receiptTotal).toBeNull();
    expect(custLimited.data.summary.pendingFollowUpCount).toBeNull();

    const funnelSupDenied = await svc.getSalesFunnel(limitedActor, { category: 'Supplier' });
    expect(funnelSupDenied.ok).toBe(false);
    expect(funnelSupDenied.error?.code).toBe('FORBIDDEN');

    const funnelCust = await svc.getSalesFunnel(limitedActor, { category: 'Customer' });
    expect(funnelCust.ok).toBe(true);
    expect(relGroupBy).toHaveBeenCalledOnce();
    expect(funnelCust.data?.total).toBe(3);
  });

  it('CJ2-04: daily brief redaction delegates to collectHiddenPartyNamesForActor (which covers fulfillment.warehouses and extended supplier sources) and never references ghost claimWarehouses', () => {
    const repoSrc = fs.readFileSync(path.join(__dirname, 'repository.ts'), 'utf8');
    const accessSrc = fs.readFileSync(path.join(__dirname, 'access.ts'), 'utf8');
    expect(repoSrc).not.toContain('claimWarehouses');
    expect(repoSrc).toContain('collectHiddenPartyNamesForActor(row.state, actor)');
    expect(accessSrc).toContain('state.fulfillment?.warehouses');
    expect(accessSrc).toContain('state.orderCosts?.expenses');
    expect(accessSrc).toContain('state.exportRebate?.claims');
    expect(accessSrc).toContain('state.payables?.prepaymentMoves');
  });

  it('CJ2-05: redacts quarantine recovery prices, supplier-hosted warehouse locations/notes, and supplier addresses >= 6 chars', () => {
    const st = emptyState();
    st.market.suppliers.push({
      id: 'sup-1', code: 'S-1', name: '隐秘印染厂', address: '江苏省苏州市盛泽工业园区88号', status: 'active',
    } as any);
    st.market.suppliers.push({
      id: 'sup-2', code: 'S-2', name: '短地址厂', address: '上海', status: 'active',
    } as any);
    st.fulfillment.warehouses.push({
      id: 'wh-sup', name: '隐秘印染厂托管仓', custodian: 'supplier', supplierId: 'sup-1', address: '江苏省苏州市盛泽工业园区88号', active: true,
    } as any);
    st.fulfillment.stock.push({
      id: 'stk-1', name: '坯布批次', batchNumber: 'B-01', quantity: 100, available: 100, unit: 'm',
      location: '隐秘印染厂托管仓 · A区', note: '存于江苏省苏州市盛泽工业园区88号',
      otherReceipt: { reason: 'surplus', source: '隐秘印染厂', evidence: '单据', unitCost: 25.5, currency: 'CNY' },
    } as any);
    st.fulfillment.stockMovements.push({
      id: 'sm-1', stockId: 'stk-1', kind: 'return', quantity: 10, at: '2026-12-30T00:00:00Z', actor: '顾言',
      location: '隐秘印染厂托管仓', note: '退至隐秘印染厂',
      quarantineDisposition: {
        decision: 'supplierReturn', taskId: 'qt-1', reportId: 'qr-1', movementId: 'm-1',
        evidence: '隐秘印染厂确认', actor: '顾言', at: '2026-12-30T01:00:00Z',
        recoveryDecision: { id: 'rd-1', actorId: 'u-1', actor: '顾言', at: '2026-12-30T01:00:00Z', amount: 1800, currency: 'CNY', reason: '隐秘印染厂扣款' },
        recoveryHistory: [{ id: 'rh-1', actorId: 'u-1', actor: '顾言', at: '2026-12-29T00:00:00Z', amount: 1500, currency: 'CNY', reason: '旧', revokedAt: '2026-12-30T00:00:00Z', revokedBy: '顾言', revokeReason: '重算' }],
      },
    } as any);
    st.fulfillment.stockTransfers = [{
      id: 'st-1', code: 'TR-1', stockId: 'stk-1', fromLocation: '隐秘印染厂托管仓', toLocation: '本司主仓',
      toWarehouseId: 'wh-self', quantity: 20, carrier: '顺丰', note: '从隐秘印染厂调出', state: 'inTransit', sentAt: '2026-12-30T00:00:00Z', sentBy: '顾言',
    } as any];
    st.fulfillment.stockCounts = [{
      id: 'sc-1', code: 'SC-1', lines: [{ stockId: 'stk-1', location: '隐秘印染厂托管仓', counted: 98, book: 100, difference: -2 }],
      note: '隐秘印染厂盘点', state: 'pending', requesterId: 'u-1', requester: '顾言', at: '2026-12-30T00:00:00Z', reviewerIds: [],
    } as any];
    st.events.push({ id: 'ev-addr', at: '2026-12-30T00:00:00Z', actor: '顾言', entityType: 'stock', entityId: 'stk-1', text: 'FOB 上海 发往 江苏省苏州市盛泽工业园区88号' });

    const invOnlyActor = makeActor({ permissions: ['inventory:read', 'orders:read'] });
    const projected = projectState(st, invOnlyActor, emptyState);
    const evText = projected.state.events.find(e => e.id === 'ev-addr')?.text || '';
    expect(evText).toContain('FOB 上海');
    expect(evText).not.toContain('江苏省苏州市盛泽工业园区88号');

    const stockRes = agentQuery(st, invOnlyActor, { type: 'stock' });
    expect(JSON.stringify(stockRes.results)).not.toContain('隐秘印染厂');
    expect(JSON.stringify(stockRes.results)).not.toContain('25.5');

    const moveRes = agentQuery(st, invOnlyActor, { type: 'stock_movement' });
    const moveStr = JSON.stringify(moveRes.results);
    expect(moveStr).not.toContain('1800');
    expect(moveStr).not.toContain('1500');
    expect(moveStr).not.toContain('隐秘印染厂');

    const trRes = agentQuery(st, invOnlyActor, { type: 'stock_transfer' });
    expect(JSON.stringify(trRes.results)).not.toContain('隐秘印染厂');

    const cntRes = agentQuery(st, invOnlyActor, { type: 'stock_count' });
    expect(JSON.stringify(cntRes.results)).not.toContain('隐秘印染厂');
  });

  it('CJ2-06: previewCreditDocument blocks agents and requires relations:read + invoices:read + accessView credit visibility', async () => {
    const repo = new MistRepository({} as any);
    const agentActor = makeActor({ permissions: ['aftersales:read', 'relations:read', 'invoices:read'], actorKind: 'agent', agentId: 'ag-1' });
    await expect(repo.previewCreditDocument(agentActor, 'ws-1', 'cr-1', 'v-1')).rejects.toMatchObject({ status: 403 });

    const st = emptyState();
    const fakeRow: any = { id: 'ws-1', companyId: 'co-1', state: st, revision: 1 };
    const noInvoicesActor = makeActor({ permissions: ['aftersales:read', 'relations:read'] });
    (repo as any).transact = async (fn: any) => fn({});
    (repo as any).own = async () => ({ actor: noInvoicesActor, row: fakeRow });
    await expect(repo.previewCreditDocument(noInvoicesActor, 'ws-1', 'cr-1', 'v-1')).rejects.toMatchObject({ status: 403 });
  });

  it('CJ2-07: blocks creating or reopening opportunities for held customer relations while allowing existing edits and linkSupplier archived merge', () => {
    const st = emptyState();
    const ctx = makeCtx();
    st.customers.push({ id: 'c-1', code: 'C-1', name: '冻结客户', currency: 'USD', creditLimit: 10000 } as any);
    st.market.relations.push({
      id: 'rel-c1', category: 'Customer', customerId: 'c-1', supplierId: '', name: '冻结客户',
      status: 'active', aliases: [], fileIds: [], note: '', contacts: [],
      hold: { reason: '合规冻结', at: '2026-12-20T00:00:00Z', actor: '管理员' },
      createdAt: '2026-12-01T00:00:00Z', updatedAt: '2026-12-20T00:00:00Z',
    } as any);

    // Existing open opportunity edit still allowed on held relation (pipeline tracking)
    st.crm.opportunities.push({
      id: 'opp-open', customerId: 'c-1', title: '存量商机', domain: 'garment', stage: 'intent',
      amount: '1000', currency: 'USD', expectedDate: '2027-02-01', owner: '顾言', ownerId: 'u-1',
      note: '', lossReason: '', devIds: [], quotationIds: [], orderIds: [], history: [],
      createdAt: '2026-12-01T00:00:00Z', updatedAt: '2026-12-01T00:00:00Z',
    } as any);
    expect(() =>
      applyCrmCommand(st, {
        type: 'crm.opportunity.save',
        payload: { id: 'opp-open', input: { customerId: 'c-1', title: '存量商机修订', domain: 'garment', amount: '900', currency: 'USD', expectedDate: '2027-02-01', ownerId: 'u-1', note: '调减' } },
      } as any, ctx),
    ).not.toThrow();

    // Advancing to won is blocked on held customer
    expect(() =>
      applyCrmCommand(st, { type: 'crm.opportunity.stage', payload: { id: 'opp-open', stage: 'won', note: '成交' } } as any, ctx),
    ).toThrow(/合规冻结|冻结/);

    // Reopen blocked on hold
    st.crm.opportunities.push({
      id: 'opp-lost', customerId: 'c-1', title: '已流失商机', domain: 'garment', stage: 'lost',
      amount: '1000', currency: 'USD', expectedDate: '2027-02-01', owner: '顾言', ownerId: 'u-1',
      note: '', lossReason: '价格', devIds: [], quotationIds: [], orderIds: [], history: [],
      createdAt: '2026-12-01T00:00:00Z', updatedAt: '2026-12-01T00:00:00Z',
    } as any);
    expect(() =>
      applyCrmCommand(st, { type: 'crm.opportunity.reopen', payload: { id: 'opp-lost', stage: 'intent', note: '客户回访' } } as any, ctx),
    ).toThrow(/合规冻结|冻结/);

    // linkSupplier still preserves archived standalone relation merge (mistRelationIdentity.test.ts:69)
    st.customers.push({ id: 'c-2', code: 'C-2', name: '正常客户', currency: 'USD', creditLimit: 10000 } as any);
    st.market.suppliers.push({ id: 's-2', code: 'S-2', name: '正常供应商', status: 'active', contacts: [] } as any);
    st.market.relations.push(
      { id: 'rel-c2', category: 'Customer', customerId: 'c-2', supplierId: '', name: '正常客户', status: 'active', aliases: [], fileIds: [], note: '', contacts: [], createdAt: '2026-12-01T00:00:00Z', updatedAt: '2026-12-01T00:00:00Z' } as any,
      { id: 'rel-s2', category: 'Supplier', customerId: '', supplierId: 's-2', name: '正常供应商', status: 'archived', aliases: [], fileIds: [], note: '', contacts: [], createdAt: '2026-12-01T00:00:00Z', updatedAt: '2026-12-01T00:00:00Z' } as any,
    );
    expect(() =>
      applyMarketCommand(st, { type: 'market.relation.linkSupplier', payload: { id: 'rel-c2', supplierId: 's-2' } } as any, ctx),
    ).not.toThrow();
  });

  it('CJ2-08: order.governance.saveDraft does not mutate order.governance when validation or permission fails', () => {
    const st = emptyState();
    st.orders.push({
      id: 'ord-legacy', code: 'SO-LEG-1', type: 'fabric', customerId: 'c-1', customer: '客户',
      season: '26FW', currency: 'USD', amount: 100, due: '2027-01-15', owner: '顾言', ownerId: 'u-1',
      state: '订单草稿', tone: 'neutral', createdAt: '2026-12-01T00:00:00Z', updatedAt: '2026-12-01T00:00:00Z',
    } as any);
    expect(st.orders[0].governance).toBeUndefined();
    const noProfitCtx = makeCtx({ can: p => p !== 'sensitive:profit' });
    expect(() =>
      applyOrderGovernanceCommand(st, {
        type: 'order.governance.saveDraft',
        payload: {
          orderId: 'ord-legacy',
          input: { kind: 'internal', internalSupply: { receiverId: 'u-1', markupPercent: 12 } } as any,
        },
      } as any, noProfitCtx),
    ).toThrow(/加成率/);
    expect(st.orders[0].governance).toBeUndefined();
  });

  it('CJ2-09: caps finance.fx.allocate receipts at 500 (exempting full settle & same-receipt merge) and qc.confirm/continue businessHistory at 200', () => {
    const st = emptyState();
    const ctx = makeCtx();
    st.bankAccounts = [
      { id: 'ba-usd', code: 'USD-1', name: 'USD', bankName: 'BOC', accountNo: '111', currency: 'USD', closed: false, openingBalance: 100000, openingDate: '2026-01-01' } as any,
      { id: 'ba-cny', code: 'CNY-1', name: 'CNY', bankName: 'BOC', accountNo: '222', currency: 'CNY', closed: false, openingBalance: 0, openingDate: '2026-01-01' } as any,
    ];
    st.receipts = [
      { id: 'rc-exist', code: 'RC-0', payer: 'C', date: '2026-12-01', currency: 'USD', amount: 1000, accountId: 'ba-usd' } as any,
      { id: 'rc-new', code: 'RC-NEW', payer: 'C', date: '2026-12-01', currency: 'USD', amount: 500, accountId: 'ba-usd' } as any,
    ];
    const existing500 = Array.from({ length: 500 }, (_, i) => ({
      receiptId: i === 0 ? 'rc-exist' : `rc-fill-${i}`,
      amount: 1,
    }));
    st.fxRecords = [{
      id: 'fx-1', code: 'FX-1', kind: 'settlement', date: '2026-12-10',
      fromAccountId: 'ba-usd', toAccountId: 'ba-cny', currency: 'USD', amount: 600,
      localCurrency: 'CNY', localAmount: 4200, rate: 7, receipts: existing500,
    } as any];

    // Partial 501st net-new link rejected
    expect(() =>
      applyMistCommand(st, {
        type: 'finance.fx.allocate',
        payload: { id: 'fx-1', receipts: [{ receiptId: 'rc-new', amount: 50 }] },
      } as any, ctx),
    ).toThrow(/上限/);

    // Same-receiptId merge allowed (netNewLinks === 0)
    const afterMerge = applyMistCommand(st, {
      type: 'finance.fx.allocate',
      payload: { id: 'fx-1', receipts: [{ receiptId: 'rc-exist', amount: 20 }] },
    } as any, ctx);
    expect(afterMerge.result).toEqual({ id: 'fx-1' });

    // Terminal full settlement (remaining 80 USD) exempted even as 501st link
    expect(() =>
      applyMistCommand(afterMerge.state, {
        type: 'finance.fx.allocate',
        payload: { id: 'fx-1', receipts: [{ receiptId: 'rc-new', amount: 80 }] },
      } as any, ctx),
    ).not.toThrow();

    // QC confirm / continue cap at 200
    st.orders.push({
      id: 'o-qc', code: 'SO-QC-1', type: 'garment', customerId: 'c-1', customer: '客户',
      state: '生产中', governance: { status: 'approved' },
    } as any);
    st.fulfillment.qcReports.push({ id: 'qr-1', taskId: 'qt-1', result: 'pass', scopeRevision: 1 } as any);
    st.fulfillment.qcTasks.push({
      id: 'qt-1', code: 'QC-1', kind: 'sample', state: 'reported',
      source: { kind: 'orderLine', orderId: 'o-qc', lineId: 'ol-qc' },
      reportIds: ['qr-1'],
      businessConfirmation: { result: 'approved', note: '首次', reportId: 'qr-1', actor: '顾言', at: '2026-12-20T00:00:00Z' },
      businessContinued: { note: '首次继续', reportId: 'qr-1', actor: '顾言', at: '2026-12-20T01:00:00Z' },
      businessHistory: Array.from({ length: 200 }, (_, i) => ({ id: `bh-${i}`, reason: 'confirmation_changed', archivedAt: '2026-12-20T00:00:00Z', archivedBy: '顾言' })),
    } as any);
    expect(() =>
      applyFulfillmentCommand(st, { type: 'fulfillment.qc.confirm', payload: { id: 'qt-1', result: 'approved', note: '再次确认' } } as any, ctx),
    ).toThrow(/上限/);
    expect(() =>
      applyFulfillmentCommand(st, { type: 'fulfillment.qc.continue', payload: { id: 'qt-1', note: '再次继续' } } as any, ctx),
    ).toThrow(/上限/);

    // First confirmation (no existing confirmation/continuation) is NEVER blocked
    st.fulfillment.qcTasks.push({
      id: 'qt-first', code: 'QC-2', kind: 'sample', state: 'reported',
      source: { kind: 'orderLine', orderId: 'o-qc', lineId: 'ol-qc' },
      reportIds: ['qr-2'],
      businessHistory: Array.from({ length: 200 }, (_, i) => ({ id: `bh2-${i}`, reason: 'confirmation_changed', archivedAt: '2026-12-20T00:00:00Z', archivedBy: '顾言' })),
    } as any);
    st.fulfillment.qcReports.push({ id: 'qr-2', taskId: 'qt-first', result: 'pass', scopeRevision: 1 } as any);
    expect(() =>
      applyFulfillmentCommand(st, { type: 'fulfillment.qc.confirm', payload: { id: 'qt-first', result: 'approved', note: '首次确认' } } as any, ctx),
    ).not.toThrow();
  });

  it('CJ2-10: bounds creditService invoice/creditLimit scans with company fencing and adds deterministic orderBy+take to lcGate', async () => {
    const invFindMany = vi.fn(async () => []);
    const clFindMany = vi.fn(async () => []);
    const prismaStub: any = {
      invoice: { findMany: invFindMany },
      creditLimit: { findMany: clFindMany, findFirst: vi.fn(async () => null), updateMany: vi.fn(async () => ({ count: 0 })) },
      creditLimitHistory: { findMany: vi.fn(async () => []), count: vi.fn(async () => 0) },
      invoiceAllocation: { findMany: vi.fn(async () => []) },
      creditNoteApplication: { findMany: vi.fn(async () => []) },
    };

    await runWithCompanyContext('co-credit', async () => {
      await computeNetOpenReceivables(prismaStub, 'rel-1');
      expect(invFindMany).toHaveBeenCalledWith(expect.objectContaining({ orderBy: { id: 'asc' }, take: 2000 }));

      const creditSvc = createCreditService({ prisma: prismaStub });
      await creditSvc.runAutoFreezeScan({ today: new Date('2026-12-31T00:00:00Z') });
      expect(invFindMany).toHaveBeenLastCalledWith(expect.objectContaining({ orderBy: { id: 'asc' }, take: 2000 }));

      await creditSvc.runAutoThawScan({ today: new Date('2026-12-31T00:00:00Z') });
      expect(clFindMany).toHaveBeenCalledWith(expect.objectContaining({
        orderBy: { id: 'asc' },
        take: 500,
      }));
    });

    const lcFindMany = vi.fn(async () => []);
    const lcPrisma: any = { letterOfCredit: { findMany: lcFindMany } };
    await evaluateLcGateForOrder({
      prisma: lcPrisma,
      orderId: 'o-1',
      stage: 'shipment',
      order: { paymentInstrument: 'L/C at sight' },
      at: new Date('2026-12-31T00:00:00Z'),
    });
    expect(lcFindMany).toHaveBeenCalledWith(expect.objectContaining({
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      take: 201,
    }));
  });

  it('CJ2-RedTeam A-1..A-7: guards short warehouse address, agentRead/access nested supplier fields, ALS/agent admin isolation, relationServiceV2 relations:read, creditService cursor & null-ctx, and lcGate >200 fail-closed', async () => {
    // A-1, A-2, A-3: short warehouse address ('上海') must NOT redact 'FOB 上海'; independent warehouse + address >= 6 + recoveryHistory + financeReviews + sample.location must redact
    const st = emptyState();
    st.market.suppliers.push({
      id: 'sup-a', code: 'SA', name: '兴华染厂', address: '江苏省苏州市盛泽工业园区88号', status: 'active',
    } as any);
    st.fulfillment.warehouses.push(
      { id: 'wh-short', name: '独立托管甲仓', custodian: 'supplier', supplierId: 'sup-a', address: '上海', active: true } as any,
      { id: 'wh-long', name: '独立托管乙仓', custodian: 'supplier', supplierId: 'sup-a', address: '浙江省绍兴市柯桥轻纺城北八区9号', active: true } as any,
    );
    st.fulfillment.samples.push({
      id: 'smp-1', code: 'SMP-1', name: '色卡', category: 'fabric', quantity: 1, available: 1, unit: 'pcs',
      location: '独立托管乙仓 · 浙江省绍兴市柯桥轻纺城北八区9号', note: '存于江苏省苏州市盛泽工业园区88号', source: { kind: 'manual' },
    } as any);
    st.fulfillment.stock.push({
      id: 'stk-a', name: '坯布', batchNumber: 'BA', quantity: 10, available: 10, unit: 'm',
      location: '独立托管甲仓', note: '存于江苏省苏州市盛泽工业园区88号',
      otherReceipt: { reason: 'surplus', source: '独立托管乙仓', evidence: '浙江省绍兴市柯桥轻纺城北八区9号入库', unitCost: 12, currency: 'CNY' },
    } as any);
    st.fulfillment.stockMovements.push({
      id: 'sm-a', stockId: 'stk-a', kind: 'return', quantity: 2, at: '2026-12-30T00:00:00Z', actor: '顾言',
      quarantineDisposition: {
        decision: 'supplierReturn', taskId: 'qt-1', reportId: 'qr-1', movementId: 'm-1',
        evidence: '兴华染厂签收', actor: '顾言', at: '2026-12-30T01:00:00Z',
        recoveryDecision: { id: 'rd-1', actorId: 'u-1', actor: '顾言', at: '2026-12-30T01:00:00Z', amount: 500, currency: 'CNY', reason: '兴华染厂扣款' },
        recoveryHistory: [{ id: 'rh-1', actorId: 'u-1', actor: '顾言', at: '2026-12-29T00:00:00Z', amount: 400, currency: 'CNY', reason: '浙江省绍兴市柯桥轻纺城北八区9号退回', revokedAt: '2026-12-30T00:00:00Z', revokedBy: '顾言', revokeReason: '独立托管甲仓复核撤回' }],
        financeReviews: [{ id: 'fr-1', at: '2026-12-30T02:00:00Z', actor: '财务', note: '独立托管乙仓已核对' }],
      },
    } as any);
    st.fulfillment.stockCounts = [{
      id: 'sc-a', code: 'SC-A', lines: [{ stockId: 'stk-a', location: '独立托管甲仓', counted: 9, book: 10, difference: -1 }],
      note: '盘点', decision: { note: '浙江省绍兴市柯桥轻纺城北八区9号确认盘亏' }, state: 'pending', requesterId: 'u-1', requester: '顾言', at: '2026-12-30T00:00:00Z', reviewerIds: [],
    } as any];
    st.events.push({ id: 'ev-port', at: '2026-12-30T00:00:00Z', actor: '顾言', entityType: 'stock', entityId: 'stk-a', text: 'FOB 上海 发货自 独立托管乙仓' });

    const finNoSup = makeActor({ permissions: ['inventory:read', 'products:read', 'vouchers:read', 'invoices:read'] });
    const projected = projectState(st, finNoSup, emptyState);
    expect(projected.state.events.find(e => e.id === 'ev-port')?.text).toContain('FOB 上海');
    expect(projected.state.events.find(e => e.id === 'ev-port')?.text).not.toContain('独立托管乙仓');
    expect(projected.state.fulfillment.samples[0].location).not.toContain('独立托管乙仓');
    expect(projected.state.fulfillment.samples[0].location).not.toContain('浙江省绍兴市柯桥轻纺城北八区9号');
    expect(projected.state.fulfillment.stock[0].note).not.toContain('江苏省苏州市盛泽工业园区88号');
    expect((projected.state.fulfillment.stockCounts as any)[0].decision.note).not.toContain('浙江省绍兴市柯桥轻纺城北八区9号');

    const stockStr = JSON.stringify(agentQuery(st, finNoSup, { type: 'stock' }).results);
    expect(stockStr).not.toContain('江苏省苏州市盛泽工业园区88号');
    expect(stockStr).not.toContain('独立托管甲仓');
    const moveStr = JSON.stringify(agentQuery(st, finNoSup, { type: 'stock_movement' }).results);
    expect(moveStr).not.toContain('浙江省绍兴市柯桥轻纺城北八区9号');
    expect(moveStr).not.toContain('独立托管甲仓');
    expect(moveStr).not.toContain('独立托管乙仓');

    // A-4: isGlobalOrgAdmin & companyWideActor reject agent / ALS null / ALS mismatch
    const agentAdmin = makeActor({ actorKind: 'agent', roles: ['owner'], roleIds: ['owner'], permissions: ['*'] } as any);
    expect(isGlobalOrgAdmin(agentAdmin)).toBe(false);
    await runWithCompanyContext(null, async () => {
      expect(isGlobalOrgAdmin(makeActor({ roles: ['owner'], roleIds: ['owner'], permissions: ['*'] }))).toBe(false);
      expect(companyWideActor(makeActor({ roles: ['owner'], roleIds: ['owner'], permissions: ['*'] }))).toBe(false);
    });
    await runWithCompanyContext('co-1', async () => {
      expect(isGlobalOrgAdmin(makeActor({ companyId: undefined, roles: ['owner'], roleIds: ['owner'], permissions: ['*'] } as any))).toBe(false);
    });

    // A-5: relationServiceV2 blocks non-Supplier funnel/360 without relations:read
    const relStub = new Proxy(
      {
        relation: {
          groupBy: vi.fn(async () => []),
          findFirst: vi.fn(async () => ({ id: 'cust-1', category: 'Customer', name: 'C', contacts: [], creditLimits: [], followUpRecords: [], opportunities: [], customerTiers: [], factoryProfile: null })),
        },
        userRole: { findMany: vi.fn(async () => []) },
        rolePermission: { findMany: vi.fn(async () => []) },
        department: { findMany: vi.fn(async () => []) },
        teamMember: { findMany: vi.fn(async () => []) },
        teamDataGrant: { findMany: vi.fn(async () => []) },
      },
      { get: (t: any, k: string) => (k in t ? t[k] : { findMany: vi.fn(async () => []), count: vi.fn(async () => 0), aggregate: vi.fn(async () => ({ _sum: {} })) }) },
    );
    const relSvc = createRelationServiceV2({ prisma: relStub as any });
    const supOnly = makeActor({ permissions: ['suppliers:read'] });
    const funnelRes = await relSvc.getSalesFunnel(supOnly, { category: 'Customer' });
    expect(funnelRes.ok).toBe(false);
    const v360Res = await relSvc.get360View(supOnly, 'cust-1');
    expect(v360Res.ok).toBe(false);

    // A-6: creditService rejects null ALS context upfront and paginates runAutoThawScan with cursor
    let outerPage = 0;
    const clFindManyPaged = vi.fn(async (args: any) => {
      if (args?.where?.relationId) return [];
      outerPage += 1;
      if (outerPage === 1) {
        return Array.from({ length: 500 }, (_, i) => ({ id: `cl-${String(i).padStart(4, '0')}`, relationId: `rel-${i}` }));
      }
      return [{ id: 'cl-0500', relationId: 'rel-500' }];
    });
    const creditStub: any = {
      $transaction: vi.fn(async (fn: any) => fn(creditStub)),
      invoice: { findMany: vi.fn(async () => []) },
      creditLimit: { findMany: clFindManyPaged, findFirst: vi.fn(async () => null), updateMany: vi.fn(async () => ({ count: 0 })) },
      creditLimitHistory: { findMany: vi.fn(async () => []), count: vi.fn(async () => 0), create: vi.fn(async () => ({ id: 'h-1' })) },
      invoiceAllocation: { findMany: vi.fn(async () => []) },
      creditNoteApplication: { findMany: vi.fn(async () => []) },
    };
    const creditSvc = createCreditService({ prisma: creditStub });
    await runWithCompanyContext(null, async () => {
      await expect(creditSvc.runAutoFreezeScan({ today: new Date('2026-12-31T00:00:00Z') })).rejects.toThrow();
      await expect(creditSvc.runAutoThawScan({ today: new Date('2026-12-31T00:00:00Z') })).rejects.toThrow();
    });
    await runWithCompanyContext('co-credit', async () => {
      const thawRes = await creditSvc.runAutoThawScan({ today: new Date('2026-12-31T00:00:00Z') });
      expect(thawRes.evaluatedFrozen).toBe(501);
      const outerCalls = clFindManyPaged.mock.calls.filter(([a]) => !a?.where?.relationId);
      expect(outerCalls).toHaveLength(2);
      expect(outerCalls[1][0]).toEqual(expect.objectContaining({ cursor: { id: 'cl-0499' }, skip: 1 }));
    });

    // A-7: lcGate fails closed when order has >200 LCs instead of silently truncating
    const overflowLcs = Array.from({ length: 201 }, (_, i) => ({
      id: `lc-${i}`, lcNumber: `LC-${i}`, status: 'Issued', amount: 1000, currency: 'USD',
      expiryDate: new Date('2027-06-01T00:00:00Z'), shipmentDeadline: new Date('2027-05-01T00:00:00Z'),
    }));
    const lcOverflowRes = await evaluateLcGateForOrder({
      prisma: { letterOfCredit: { findMany: vi.fn(async () => overflowLcs) } } as any,
      orderId: 'o-overflow',
      stage: 'shipment:release',
      order: { paymentInstrument: 'L/C at sight' },
      at: new Date('2026-12-31T00:00:00Z'),
    });
    expect(lcOverflowRes.eligible).toBe(false);
    expect(lcOverflowRes.blockingReasons).toContain('LC_QUERY_FAILED');
  });
});
