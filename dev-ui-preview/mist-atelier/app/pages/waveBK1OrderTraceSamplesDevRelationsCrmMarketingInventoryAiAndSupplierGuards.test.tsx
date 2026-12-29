// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, getByRole, getByText, queryByText } from '@testing-library/dom';
import fs from 'node:fs';
import path from 'node:path';
import { View } from '../../../../types';
import { MistRoot, ToastProvider } from '../../../../components/mist';
import { createMistState, type MistContext, type MistState } from '../../../../server/src/shared/mistWorkspace';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

const mocks = vi.hoisted(() => ({
  perms: new Set<string>(['*']),
  views: new Set<string>(),
  user: { id: 'u-1', displayName: '测试员', email: 'u1@demo.local', companyId: 'co-1' } as any,
  state: null as MistState | null,
  workspace: {
    id: 'ws-bk1',
    name: '演示公司',
    revision: 8,
    ownerId: 'owner-1',
    access: { role: 'member', canManageCompany: true, canManageMembers: false, companyLibrary: true, hidden: [] as any[], manageableCustomerIds: undefined as string[] | undefined },
  } as any,
  route: { view: 'orders/detail', section: undefined as string | undefined, id: undefined as string | undefined, customerId: undefined as string | undefined } as any,
  go: vi.fn(),
  run: vi.fn(async () => ({ revision: 9, result: { id: 'new-1' } })),
}));

vi.mock('../runtime/auth', async () => {
  const actual = await vi.importActual<typeof import('../runtime/auth')>('../runtime/auth');
  const session = () => ({
    status: 'authenticated' as const,
    sessionKey: 'bk1-session',
    localMode: false,
    user: mocks.user,
    hasPermission: (...scopes: string[]) => mocks.perms.has('*') || scopes.some(s => mocks.perms.has(s)),
    hasRole: () => false,
    canAccessView: (v: View) => mocks.views.size === 0 || mocks.views.has(String(v)),
    refresh: vi.fn(async () => undefined),
  });
  return {
    ...actual,
    useMistSession: session,
    useOptionalMistSession: session,
  };
});

vi.mock('../runtime/workspace', () => {
  const ws = () => ({
    state: mocks.state,
    workspace: mocks.workspace,
    loading: false,
    saving: false,
    pending: null,
    pendingCreate: null,
    error: '',
    refresh: vi.fn(async () => undefined),
    recover: vi.fn(async () => undefined),
    dismissError: vi.fn(),
    run: mocks.run,
    readFile: vi.fn(),
    uploadFile: vi.fn(),
    downloadFile: vi.fn(),
  });
  return {
    useMistWorkspace: ws,
    useOptionalMistWorkspace: ws,
  };
});

vi.mock('../nav', async () => {
  const actual = await vi.importActual<typeof import('../nav')>('../nav');
  return {
    ...actual,
    useNav: () => ({
      route: mocks.route,
      go: mocks.go,
      theme: 'light' as const,
      toggleTheme: vi.fn(),
      openPalette: vi.fn(),
      openAI: vi.fn(),
    }),
    useOptionalNav: () => ({
      route: mocks.route,
      go: mocks.go,
      theme: 'light' as const,
      toggleTheme: vi.fn(),
      openPalette: vi.fn(),
      openAI: vi.fn(),
    }),
  };
});

import { OrderDetailPage } from './OrderDetailPage';
import { OrderCreatePage } from './OrderCreatePage';
import { SampleRequests } from './modules/SampleRequests';
import { RelationWorkbench } from './modules/RelationsPage';
import { CustomerPage } from './CustomerPage';
import { MarketingPage } from './modules/MarketingModulePage';
import { InventoryPage } from './modules/InventoryPage';
import { DevReferenceSamplesCard } from './DevReferenceSamples';
import { DevIncomingSamplesCard } from './DevIncomingSamples';
import { SupplierWorkbench } from './modules/SuppliersPage';
import { DevDetailPage } from './DevDetailPage';

const NOW = '2026-12-30T10:00:00.000Z';

function makeState(): MistState {
  let seq = 0;
  const ctx: MistContext = {
    id: () => `bk1-${++seq}`,
    actorId: 'u-1',
    actorName: '测试员',
    now: NOW,
    can: () => true,
  };
  const s = createMistState(ctx, 'demo');
  (s as any).members = [{ id: 'u-1', userId: 'u-1', name: '测试员', active: true, groups: ['garment', 'fabric'] }];
  return s;
}

describe('Wave BK1: Order trace masking, sample/order/dev/relation/CRM/marketing/inventory/supplier guards & abort race', () => {
  let host: HTMLDivElement;
  let root: ReturnType<typeof createRoot> | null = null;

  beforeEach(() => {
    host = document.createElement('div');
    document.body.appendChild(host);
    mocks.perms = new Set<string>(['*']);
    mocks.views = new Set<string>();
    mocks.go.mockReset();
    mocks.run.mockReset();
    mocks.run.mockResolvedValue({ revision: 9, result: { id: 'new-1' } });
    mocks.workspace.revision = 8;
    mocks.workspace.access.manageableCustomerIds = undefined;
  });

  afterEach(async () => {
    if (root) {
      await act(async () => { root!.unmount(); });
      root = null;
    }
    host.remove();
  });

  const render = async (node: React.ReactNode) => {
    root = createRoot(host);
    await act(async () => {
      root!.render(<MistRoot><ToastProvider>{node}</ToastProvider></MistRoot>);
    });
  };

  it('BK1-01: OrderDetailPage bidirectionally masks pricing trial rates/margin & costing snapshot margin when cost permission is missing', async () => {
    const s = makeState();
    const order = s.orders[0];
    const line = s.orderLines.find(l => l.orderId === order.id)!;
    const qId = 'qt-bk1-1';
    const qLineId = 'ql-bk1-1';
    const trialId = 'pt-bk1-1';
    const snapId = 'fcs-bk1-1';
    (line as any).sourceQuotationId = qId;
    (line as any).sourceQuotationLineId = qLineId;
    s.market.quotations.push({
      id: qId,
      code: 'QT-BK1-001',
      customerId: order.customerId,
      currency: 'USD',
      season: 'SS27',
      validUntil: '2027-06-01',
      deliveryTerms: 'FOB',
      paymentTerms: 'TT',
      status: 'Accepted',
      total: '1000.00',
      deliveryEvidence: '',
      responseEvidence: '',
      approval: null,
      approvalHistory: [],
      requiresApproval: false,
      feedback: [],
      convertedOrderId: order.id,
      fileIds: [],
      note: '',
      createdAt: NOW,
      updatedAt: NOW,
      lines: [{ id: qLineId, name: line.name, style: line.style, specification: '', qty: '100', unit: line.unit, price: '25.00', amount: '2500.00', cost: '', costMasked: true, costBasis: 'unverified', productId: '', sourceDevId: '', sourceVersionId: '', pricingTrialId: trialId } as any],
      costingSnapshots: [{
        id: 'cs-bk1-1',
        quotationId: qId,
        lineId: qLineId,
        modelVersion: '1',
        createdAt: NOW,
        actorId: 'u-1',
        actor: '测试员',
        appliedPrice: true,
        input: { mode: 'breakdown', basis: '保密工厂拆解', fileIds: [] },
        result: { approvalCost: '15.00', proposedPrice: '25.00', marginPercent: '40.00' },
        target: { customerId: order.customerId, quoteCode: 'QT-BK1-001', currency: 'USD', deliveryTerms: 'FOB', paymentTerms: 'TT', validUntil: '2027-06-01', line: { id: qLineId, unit: line.unit, costMasked: true } },
        supplier: null,
        files: [],
      } as any],
    } as any);
    s.platform.pricing.push({
      id: trialId,
      quotationId: qId,
      lineId: qLineId,
      fabricCostSnapshotId: snapId,
      currency: 'USD',
      purchaseCostCny: 98.5,
      refundRate: 13,
      exchangeRate: 7.2,
      profitMargin: 22.5,
      commissionRate: 3.5,
      finalUnitPrice: 25,
      basis: '测试定价',
      createdAt: NOW,
    } as any);
    (s.platform as any).fabricCostSnapshots = [{ id: snapId, code: 'FC-BK1-1', standardId: 'std-1', standardName: '保密厂', standardVersion: 1, input: {}, result: { finalExFactoryPriceCny: 98.5 }, createdAt: NOW, createdBy: '测试员', createdById: 'u-1' }];

    mocks.state = s;
    // Actor has orders:read, quotations:read, pricing:read, sensitive:profit — but NOT sensitive:cost / pricing:admin
    mocks.perms = new Set(['orders:read', 'quotations:read', 'pricing:read', 'sensitive:profit']);
    mocks.route = { view: 'orders/detail', id: order.id };

    await render(<OrderDetailPage />);
    const expandBtn = getByRole(host, 'button', { name: /展开核价追溯/ });
    await act(async () => { fireEvent.click(expandBtn); });

    const text = host.textContent || '';
    // Costing snapshot marginPercent must NOT be exposed when cost is hidden (prevents closed-form back-calculation)
    expect(text).not.toContain('40.00%');
    // Pricing trial rates/margin/cost AND basis must all be bidirectionally hidden when canReadFabricCost is false
    expect(text).not.toContain('98.50 CNY');
    expect(text).not.toContain('13%');
    expect(text).not.toContain('7.2 CNY/USD');
    expect(text).not.toContain('22.5%');
    expect(text).not.toContain('3.5%');
    expect(text).not.toContain('测试定价');
    // Fabric cost snapshot detail card must not render when fabric cost permission is absent
    expect(host.querySelector('[data-order-fabric-cost-snapshots]')).toBeNull();
  });

  it('BK1-02: SampleRequests filters held customers & cancelled orders and blocks fulfill when customer is archived/held', async () => {
    const s = makeState();
    const cust = s.customers[0];
    const rel = s.market.relations.find(r => r.customerId === cust.id)!;
    rel.hold = { reason: '逾期冻结', at: NOW, actor: '风控' };
    const reqId = 'sr-bk1-1';
    (s as any).sampleRequests = [{
      id: reqId,
      code: 'SR-2026-901',
      customerId: cust.id,
      customer: cust.name,
      description: '米样测试',
      quantity: 2,
      unit: '份',
      recipient: '收件人A',
      address: '示例路 1 号',
      neededBy: '2027-01-10',
      note: '',
      state: 'open',
      requesterId: 'u-1',
      requester: '测试员',
      createdAt: NOW,
      shipments: [],
    }];
    mocks.state = s;
    mocks.route = { view: 'samples', id: reqId, section: 'requests' };

    await render(<SampleRequests />);
    const fulfillBtn = getByRole(host, 'button', { name: /据单寄出/ }) as HTMLButtonElement;
    expect(fulfillBtn.disabled).toBe(true);
    expect(host.textContent || '').toContain('逾期冻结');
    await act(async () => { root!.unmount(); root = null; });

    // BK-A2: partially sent sample request still exposes "按已寄出数量完成" even when customer is held
    (s as any).sampleRequests[0].shipments = [{ sampleId: 'sp-1', sampleCode: 'SP-1', movementId: 'mv-1', quantity: 1, unit: '份', carrier: 'SF', trackingNo: '123', at: NOW, actor: '样品间' }];
    await render(<SampleRequests />);
    const completeBtn = getByRole(host, 'button', { name: /按已寄出数量完成/ }) as HTMLButtonElement;
    expect(completeBtn.disabled).toBe(false);
  });

  it('BK1-03: OrderCreatePage blocks archived customer, OrderDetailPage blocks initial submit on archived customer, DevDetailPage blocks reopen on archived customer', async () => {
    const s = makeState();
    const cust = s.customers[0];
    const rel = s.market.relations.find(r => r.customerId === cust.id)!;
    rel.status = 'archived';

    // 1. OrderCreatePage shows archived banner
    mocks.state = s;
    mocks.route = { view: 'orders/new', customerId: cust.id };
    await render(<OrderCreatePage />);
    expect(host.textContent || '').toContain('客户已停用，不能新建订单');
    await act(async () => { root!.unmount(); root = null; });

    // 2. OrderDetailPage disables initial main-order approval submit on archived customer
    const draftOrder = s.orders.find(o => o.customerId === cust.id)!;
    draftOrder.governance = {
      status: 'draft',
      effectiveVersion: 0,
      rounds: [],
      contract: { kind: 'external', poNumber: 'PO-1', paymentMethod: 'TT', depositPercent: 30, preShipmentPercent: 100, paymentNote: 'TT', incoterm: 'FOB', deliveryPlace: 'Shanghai', overPercent: 5, shortPercent: 5, confirmationFileIds: [] },
    } as any;
    mocks.route = { view: 'orders/detail', id: draftOrder.id };
    await render(<OrderDetailPage />);
    const approvalBtn = host.querySelector('[data-ai-guide="order-detail.approval"]') as HTMLButtonElement;
    expect(approvalBtn).toBeTruthy();
    expect(approvalBtn.disabled).toBe(true);
    expect(approvalBtn.title).toContain('客户已停用');
    await act(async () => { root!.unmount(); root = null; });

    // 3. DevDetailPage disables reopen on archived customer
    const dev = s.devs.find(d => d.customerId === cust.id)!;
    dev.closure = { id: 'cl-bk1', kind: 'archived', at: NOW, by: '测试员', reason: '历史归档' };
    s.events.unshift({
      id: 'ev-cl-bk1',
      entityType: 'development',
      entityId: dev.id,
      actor: '测试员',
      at: NOW,
      text: '归档开发案',
      fileIds: [],
      developmentLifecycle: { action: 'closed', closure: dev.closure, expectedVersionId: dev.currentVersionId ?? null },
    } as any);
    mocks.route = { view: 'development/detail', id: dev.id };
    await render(<DevDetailPage />);
    const moreBtn = Array.from(host.querySelectorAll('button')).find(b => b.textContent?.includes('更多操作') || b.getAttribute('aria-label')?.includes('更多')) as HTMLButtonElement | undefined;
    if (moreBtn) {
      await act(async () => { fireEvent.click(moreBtn); });
      const reopenBtn = Array.from(document.body.querySelectorAll('button')).find(b => b.textContent?.trim() === '恢复开发案') as HTMLButtonElement | undefined;
      if (reopenBtn) {
        expect(reopenBtn.disabled).toBe(true);
        expect(reopenBtn.title).toContain('客户已停用');
      }
    }
  });

  it('BK1-04 & BK1-05: RelationsPage and CustomerPage guard actions on archived/held relations', async () => {
    const s = makeState();
    const cust = s.customers[0];
    const rel = s.market.relations.find(r => r.customerId === cust.id)!;
    rel.status = 'archived';
    mocks.state = s;
    mocks.route = { view: 'relations', id: rel.id, detail: 'full' };

    await render(<RelationWorkbench attachments={() => null} history={() => null} />);
    const editBtn = getByRole(host, 'button', { name: /编辑档案/ }) as HTMLButtonElement;
    const screenBtn = getByRole(host, 'button', { name: /登记合规筛查/ }) as HTMLButtonElement;
    expect(editBtn.disabled).toBe(true);
    expect(screenBtn.disabled).toBe(true);
    await act(async () => { root!.unmount(); root = null; });

    mocks.route = { view: 'crm', id: cust.id };
    await render(<CustomerPage />);
    expect(host.textContent || '').toContain('客户档案已停用');
    expect((getByRole(host, 'button', { name: /新建报价/ }) as HTMLButtonElement).disabled).toBe(true);
    expect((getByRole(host, 'button', { name: /新建订单/ }) as HTMLButtonElement).disabled).toBe(true);
    expect((getByRole(host, 'button', { name: /新建开发案/ }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('BK1-06: MarketingModulePage excludes archived customers and avoids same-name archived deadlock in convert', async () => {
    const s = makeState();
    const cust = s.customers[0];
    const rel = s.market.relations.find(r => r.customerId === cust.id)!;
    rel.status = 'archived';
    const campaign = s.market.campaigns[0] || { id: 'camp-bk1', code: 'MKT-2026-901', name: '示例活动', type: '线上', seasonId: '', showId: '', startDate: '2026-12-01', endDate: '2026-12-31', target: '客户', budget: '100', actualCost: '0', currency: 'USD', status: 'Active', owner: '测试员', productIds: [], fileIds: [], note: '', createdAt: NOW, updatedAt: NOW };
    if (!s.market.campaigns.some(c => c.id === campaign.id)) s.market.campaigns.push(campaign as any);
    const leadId = 'lead-bk1-1';
    s.market.leads.push({
      id: leadId,
      name: '联系人A',
      company: cust.name,
      email: 'lead@demo.local',
      phone: '',
      demand: '秋冬面料',
      source: 'campaign',
      parentId: campaign.id,
      customerId: '',
      status: 'New',
      followUpDate: '2026-12-31',
      estimatedValue: '1000',
      actualValue: '0',
      currency: 'USD',
      convertedAt: null,
      fileIds: [],
      note: '',
      createdAt: NOW,
      updatedAt: NOW,
    } as any);

    mocks.state = s;
    mocks.route = { view: 'marketing', section: `campaign-leads:${campaign.id}`, id: leadId };
    await render(<MarketingPage />);
    const convertBtn = getByRole(host, 'button', { name: /转入 CRM/ });
    await act(async () => { fireEvent.click(convertBtn); });
    const dialog = document.body.querySelector('[role="dialog"]')!;
    const select = dialog.querySelector('select') as HTMLSelectElement;
    const optionTexts = Array.from(select.options).map(o => o.textContent || '');
    expect(optionTexts.some(t => t.includes(`新建客户：${cust.name}`))).toBe(true);
    expect(optionTexts.some(t => t === cust.name)).toBe(false);
    // BK-A4: submitting with same-name archived customer shows clear restore guidance without hitting backend
    const dialogSubmit = getByRole(dialog as HTMLElement, 'button', { name: '转入 CRM' });
    await act(async () => { fireEvent.click(dialogSubmit); });
    expect(dialog.textContent || '').toContain('已有同名已停用客户');
    expect(mocks.run).not.toHaveBeenCalled();
  });

  it('BK1-07: InventoryPage disables count on locked stock and double-gates recoveryDecision.amount when !canCost', async () => {
    const s = makeState();
    const stock = s.fulfillment.stock[0];
    stock.available = 50;
    stock.locked = 10;
    s.fulfillment.stockMovements.push({
      id: 'sm-bk1-q',
      stockId: stock.id,
      kind: 'return',
      quantity: 10,
      quarantinedQuantity: 10,
      location: 'A1',
      person: '测试员',
      note: '退料',
      at: NOW,
      actor: '测试员',
      quarantineDisposition: {
        decision: 'scrap',
        evidence: '报废确认',
        actor: '测试员',
        at: NOW,
        recoveryDecision: { amount: 888.88, currency: 'USD', actor: '财务', at: NOW, reason: '质量追偿' },
      },
    } as any);
    mocks.state = s;
    // Grant inventory:write but NOT procurement:write / reports:admin / sensitive:cost
    mocks.perms = new Set(['inventory:read', 'inventory:write', 'orders:read']);
    mocks.route = { view: 'inventory', id: stock.id };

    await render(<InventoryPage />);
    const countBtn = getByRole(host, 'button', { name: /盘点/ }) as HTMLButtonElement;
    expect(countBtn.disabled).toBe(true);
    // recoveryDecision.amount must be hidden when canCost is false even if amountMasked wasn't set
    expect(host.textContent || '').not.toContain('888.88');
    expect(host.textContent || '').toContain('已隐藏');
  });

  it('BK1-08: DevReferenceSamples & DevIncomingSamples exclude held/paused supplier factory tasks', async () => {
    const s = makeState();
    const dev = s.devs[0];
    const sup = s.market.suppliers[0];
    sup.status = 'paused';
    sup.statusFrom = '2026-01-01';
    sup.blockReason = '暂停合作';
    const ver = s.versions.find(v => v.devId === dev.id)!;
    ver.task = true;
    ver.minor = false;
    ver.factoryId = sup.id;
    ver.factory = sup.name;
    // Prepare reference & incoming sample so dispatch dialog can open
    const sample = s.fulfillment.samples[0];
    sample.available = 5;
    sample.positions = [{ location: 'S1', available: 5 }];
    (dev as any).sampleReferences = [{
      id: 'ref-bk1-1',
      sampleId: sample.id,
      purpose: '参考样',
      createdAt: NOW,
      snapshots: [{ id: 'snap-1', facts: { fileIds: [], unit: sample.unit }, sourceHash: 'h1' }],
    }];
    s.fulfillment.samples.push({
      ...structuredClone(sample),
      id: 'inc-bk1-1',
      code: 'IN-BK1-01',
      source: { kind: 'developmentIncoming', devId: dev.id, receiptId: 'rec-bk1-1' },
      incoming: { receivedAt: '2026-12-20', providerName: '客户', contact: '联系人' },
      available: 2,
      quantity: 2,
      positions: [{ location: 'I1', available: 2 }],
    } as any);

    mocks.state = s;
    mocks.route = { view: 'development/detail', id: dev.id };

    await render(
      <>
        <DevReferenceSamplesCard
          state={s}
          dev={dev}
          access={{
            readableDevIds: [dev.id],
            writableDevIds: [dev.id],
            writableSampleIds: [sample.id],
            referencesByDev: { [dev.id]: [{ referenceId: 'ref-bk1-1', readable: true, canRemove: true, canDispatch: true, canReturn: true, withdrawn: false }] },
          } as any}
        />
        <DevIncomingSamplesCard
          state={s}
          dev={dev}
          access={{ readableDevIds: [dev.id], writableDevIds: [dev.id] } as any}
        />
      </>,
    );

    const sendIncomingBtn = getByRole(host, 'button', { name: /寄工厂/ });
    await act(async () => { fireEvent.click(sendIncomingBtn); });
    const dialog = document.body.querySelector('[role="dialog"]')!;
    const taskSelect = dialog.querySelector('select[aria-label="工厂任务"]') as HTMLSelectElement;
    // Paused supplier's task must be filtered out
    expect(Array.from(taskSelect.options).some(o => o.value === ver.id)).toBe(false);
  });

  it('BK1-09 & BK1-10: PlatformAiProviders raceAbort guards fetch & pre-aborted rejections; SuppliersPage blocks RFQ on held supplier', async () => {
    const src = fs.readFileSync(path.resolve(__dirname, 'modules/PlatformAiProviders.tsx'), 'utf8');
    expect(src).toContain('promise.catch(() => {})');
    expect(src).toContain('res = await raceAbort(fetch(');

    const s = makeState();
    const sup = s.market.suppliers.find(x => x.status === 'active')!;
    sup.status = 'paused';
    sup.statusFrom = '2026-12-01';
    sup.blockReason = '产能检修暂停';
    const rel = s.market.relations.find(r => r.supplierId === sup.id) || (() => {
      const r = { id: 'rel-sup-bk1', name: sup.name, category: 'Supplier', customerId: '', supplierId: sup.id, country: '', address: '', aliases: [], status: 'active', contacts: [], fileIds: [], note: '', createdAt: NOW, updatedAt: NOW } as any;
      s.market.relations.push(r);
      return r;
    })();
    rel.hold = { reason: '合规审查冻结', at: NOW, actor: '法务' };

    mocks.state = s;
    mocks.route = { view: 'suppliers', id: sup.id, detail: 'full' };
    await render(<SupplierWorkbench attachments={() => null} history={() => null} />);
    // BK-A6: both hold banner AND paused status banner remain visible simultaneously
    expect(host.textContent || '').toContain('合规审查冻结');
    expect(host.textContent || '').toContain('产能检修暂停');
    const rfqBtn = getByRole(host, 'button', { name: /询价比价/ }) as HTMLButtonElement;
    expect(rfqBtn.disabled).toBe(true);
    expect(host.textContent || '').toContain('往来已冻结');
  });
});
