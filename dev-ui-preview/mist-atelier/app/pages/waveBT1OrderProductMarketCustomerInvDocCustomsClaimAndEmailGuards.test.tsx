// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MistRoot, ToastProvider } from '../../../../components/mist';
import { Nav, type NavCtx } from '../nav';
import * as authRuntime from '../runtime/auth';
import * as workspaceRuntime from '../runtime/workspace';
import { OrderSourceDialog } from './OrderSourceDialog';
import { ProductProfile } from './modules/ProductParts';
import { MailReviewPanel, type ExecFailureSnapshot } from './modules/MailReviewPanel';
import { MarketingPage } from './modules/MarketingModulePage';
import { ClaimRepairWork } from './modules/ClaimRepairWork';
import type { ModuleEditorSpec } from './modules/ModuleWorkbench';
import { createFulfillmentState } from '../../../../server/src/shared/mistFulfillment';
import { createMarketState } from '../../../../server/src/shared/mistMarket';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;
let host: HTMLDivElement | null = null;

function makeNavValue(route: NavCtx['route']): NavCtx {
  return {
    route,
    go: vi.fn(),
    theme: 'light',
    toggleTheme: vi.fn(),
    openPalette: vi.fn(),
    openAI: vi.fn(),
  };
}

function mountNode(node: React.ReactElement) {
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  act(() => {
    root!.render(node);
  });
  return host;
}

afterEach(() => {
  if (root) {
    act(() => {
      root!.unmount();
    });
    root = null;
  }
  host?.remove();
  host = null;
  document.querySelectorAll('.mist-dialog-backdrop, .mist-drawer-backdrop').forEach(el => el.remove());
  vi.restoreAllMocks();
});

function makeWorkspaceState() {
  const market = createMarketState();
  market.relations = [
    {
      id: 'rel-own',
      name: '自有客户A',
      category: 'Customer',
      customerId: 'c-own',
      supplierId: '',
      country: 'US',
      address: 'NYC',
      aliases: [],
      status: 'active',
      contacts: [],
      createdAt: '2026-10-01T00:00:00.000Z',
      updatedAt: '2026-10-01T00:00:00.000Z',
      fileIds: [],
      note: '',
    },
    {
      id: 'rel-other',
      name: '他人客户B',
      category: 'Customer',
      customerId: 'c-other',
      supplierId: '',
      country: 'GB',
      address: 'LDN',
      aliases: [],
      status: 'active',
      contacts: [],
      createdAt: '2026-10-01T00:00:00.000Z',
      updatedAt: '2026-10-01T00:00:00.000Z',
      fileIds: [],
      note: '',
    },
    {
      id: 'rel-held',
      name: '冻结客户C',
      category: 'Customer',
      customerId: 'c-held',
      supplierId: '',
      country: 'DE',
      address: 'BER',
      aliases: [],
      status: 'active',
      hold: { reason: '逾期冻结', at: '2026-10-02T00:00:00.000Z', actor: '主管' },
      contacts: [],
      createdAt: '2026-10-01T00:00:00.000Z',
      updatedAt: '2026-10-01T00:00:00.000Z',
      fileIds: [],
      note: '',
    },
    {
      id: 'rel-arch',
      name: '停用客户D',
      category: 'Customer',
      customerId: 'c-arch',
      supplierId: '',
      country: 'FR',
      address: 'PAR',
      aliases: [],
      status: 'archived',
      contacts: [],
      createdAt: '2026-10-01T00:00:00.000Z',
      updatedAt: '2026-10-01T00:00:00.000Z',
      fileIds: [],
      note: '',
    },
  ];
  return {
    customers: [
      { id: 'c-own', code: 'CUS-0001', name: '自有客户A', country: 'US', city: 'NYC', industry: 'Apparel', owner: 'Sales A', ownerId: 'u-1', grade: 'A', currency: 'USD', terms: 'T/T 30', incoterm: 'FOB', categories: '成衣', creditLimit: 50000, since: '2026-01-01' },
      { id: 'c-other', code: 'CUS-0002', name: '他人客户B', country: 'GB', city: 'LDN', industry: 'Apparel', owner: 'Sales B', ownerId: 'u-2', grade: 'A', currency: 'USD', terms: 'T/T 30', incoterm: 'FOB', categories: '成衣', creditLimit: 50000, since: '2026-01-01' },
      { id: 'c-held', code: 'CUS-0003', name: '冻结客户C', country: 'DE', city: 'BER', industry: 'Apparel', owner: 'Sales A', ownerId: 'u-1', grade: 'B', currency: 'USD', terms: 'T/T 30', incoterm: 'FOB', categories: '成衣', creditLimit: 10000, since: '2026-01-01' },
      { id: 'c-arch', code: 'CUS-0004', name: '停用客户D', country: 'FR', city: 'PAR', industry: 'Apparel', owner: 'Sales A', ownerId: 'u-1', grade: 'C', currency: 'USD', terms: 'T/T 30', incoterm: 'FOB', categories: '成衣', creditLimit: 10000, since: '2026-01-01' },
    ],
    contacts: [],
    devs: [
      {
        id: 'dev-own',
        code: 'DEV-001',
        name: '自有开发款',
        customerId: 'c-own',
        customer: '自有客户A',
        ownerId: 'u-1',
        owner: 'Sales A',
        versionIds: ['ver-own'],
        currentVersionId: 'ver-own',
        values: { domain: 'garment', initiator: 'customer', style: 'ST-OWN', season: 'SS27', targetCurrency: 'USD', targetUnit: '件', factories: [] },
        createdAt: '2026-10-01T00:00:00.000Z',
        updatedAt: '2026-10-01T00:00:00.000Z',
      },
      {
        id: 'dev-other',
        code: 'DEV-002',
        name: '他人开发款',
        customerId: 'c-other',
        customer: '他人客户B',
        ownerId: 'u-2',
        owner: 'Sales B',
        versionIds: ['ver-other'],
        currentVersionId: 'ver-other',
        values: { domain: 'garment', initiator: 'customer', style: 'ST-OTHER', season: 'SS27', targetCurrency: 'USD', targetUnit: '件', factories: [] },
        createdAt: '2026-10-01T00:00:00.000Z',
        updatedAt: '2026-10-01T00:00:00.000Z',
      },
      {
        id: 'dev-held',
        code: 'DEV-003',
        name: '冻结客户专属款',
        customerId: 'c-held',
        customer: '冻结客户C',
        ownerId: 'u-1',
        owner: 'Sales A',
        versionIds: ['ver-held'],
        currentVersionId: 'ver-held',
        values: { domain: 'garment', initiator: 'customer', style: 'ST-HELD', season: 'SS27', targetCurrency: 'USD', targetUnit: '件', factories: [] },
        createdAt: '2026-10-01T00:00:00.000Z',
        updatedAt: '2026-10-01T00:00:00.000Z',
      },
    ],
    versions: [
      {
        id: 'ver-own',
        devId: 'dev-own',
        label: 'V1',
        factory: '工厂甲',
        factoryId: 'sup-1',
        fabric: '棉',
        size: 'M',
        fileIds: [],
        confirmations: [{ id: 'cf-1', result: 'approved', at: '2026-10-02T00:00:00.000Z', actor: 'Sales A', note: 'OK' }],
      },
      {
        id: 'ver-other',
        devId: 'dev-other',
        label: 'V1',
        factory: '工厂甲',
        factoryId: 'sup-1',
        fabric: '棉',
        size: 'M',
        fileIds: [],
        confirmations: [{ id: 'cf-2', result: 'approved', at: '2026-10-02T00:00:00.000Z', actor: 'Sales B', note: 'OK' }],
      },
      {
        id: 'ver-held',
        devId: 'dev-held',
        label: 'V1',
        factory: '工厂甲',
        factoryId: 'sup-1',
        fabric: '棉',
        size: 'M',
        fileIds: [],
        confirmations: [{ id: 'cf-3', result: 'approved', at: '2026-10-02T00:00:00.000Z', actor: 'Sales A', note: 'OK' }],
      },
    ],
    drafts: [],
    orders: [],
    orderLines: [],
    productions: [],
    invoices: [],
    files: [{ id: 'f-1', name: 'proof.pdf', size: 1024, mimeType: 'application/pdf', createdAt: '2026-10-01T00:00:00.000Z' }],
    events: [],
    tasks: [],
    notifications: [],
    calendar: [],
    crm: { followUps: [], opportunities: [] },
    members: [{ userId: 'u-1', name: 'Sales A' }],
    memberGroups: [{ userId: 'u-1', name: 'Sales A', groups: ['garment'] }],
    settings: { workspaceName: '测试租户', businessClock: { mode: 'fixed', at: '2026-10-15T08:00:00.000Z', timezone: 'Asia/Shanghai' } },
    fulfillment: createFulfillmentState(),
    market,
    platform: { boms: [], risks: [], claims: [], claimGoods: [] },
    access: { manageableCustomerIds: ['c-own', 'c-held', 'c-arch'] },
  } as any;
}

function mockSession(extraPerms: string[] = []) {
  const perms = new Set([
    'orders:read',
    'orders:write',
    'quotations:read',
    'quotations:write',
    'quotations:convert',
    'products:read',
    'products:write',
    'marketing:read',
    'marketing:write',
    'relations:read',
    'relations:write',
    'email:read',
    'email:write',
    'aftersales:read',
    'aftersales:write',
    'inventory:write',
    ...extraPerms,
  ]);
  const sessionObj: any = {
    sessionKey: 'sess-bt1',
    localMode: false,
    user: { id: 'u-1', name: 'Sales A', email: 'sales-a@example.test', role: 'sales' },
    hasPermission: (code: string) => perms.has(code),
    canAccessView: () => true,
  };
  vi.spyOn(authRuntime, 'useMistSession').mockReturnValue(sessionObj);
  vi.spyOn(authRuntime, 'useOptionalMistSession').mockReturnValue(sessionObj);
  return sessionObj;
}

describe('Wave BT1 — Order/Product/Marketing customer scope guards and 409 revision-lock self-healing across modules', () => {
  it('BT1-01 & BT1-02: OrderSourceDialog filters out-of-scope quotations/versions/customer-initiated products and self-heals expectedRevision on 409 conflict', async () => {
    mockSession();
    const state = makeWorkspaceState();
    state.market.quotations = [
      {
        id: 'q-own',
        code: 'QT-2026-001',
        customerId: 'c-own',
        currency: 'USD',
        season: 'SS27',
        validUntil: '2026-12-31',
        deliveryTerms: 'FOB',
        paymentTerms: 'T/T 30',
        status: 'Accepted',
        total: '1000.00',
        lines: [{ id: 'ql-1', style: 'ST-OWN', name: '自有衬衫', specification: 'M', qty: '100', unit: '件', price: '10.00', amount: '1000.00', cost: '6.00', costBasis: 'manual', sourceDevId: 'dev-own', sourceVersionId: 'ver-own', productId: '' }],
        createdAt: '2026-10-03T00:00:00.000Z',
        updatedAt: '2026-10-03T00:00:00.000Z',
        fileIds: [],
        note: '',
        convertedOrderId: null,
      },
      {
        id: 'q-other',
        code: 'QT-2026-002',
        customerId: 'c-other',
        currency: 'USD',
        season: 'SS27',
        validUntil: '2026-12-31',
        deliveryTerms: 'FOB',
        paymentTerms: 'T/T 30',
        status: 'Accepted',
        total: '2000.00',
        lines: [{ id: 'ql-2', style: 'ST-OTHER', name: '越权衬衫', specification: 'M', qty: '200', unit: '件', price: '10.00', amount: '2000.00', cost: '6.00', costBasis: 'manual', sourceDevId: 'dev-other', sourceVersionId: 'ver-other', productId: '' }],
        createdAt: '2026-10-03T00:00:00.000Z',
        updatedAt: '2026-10-03T00:00:00.000Z',
        fileIds: [],
        note: '',
        convertedOrderId: null,
      },
    ];
    state.market.products = [
      {
        id: 'prod-own',
        sku: 'SKU-OWN',
        name: '自有客户专属成衣',
        category: 'garment',
        status: 'active',
        season: 'SS27',
        supplierId: '',
        supplierCode: '',
        composition: '100% Cotton',
        specification: 'M',
        color: 'White',
        specs: {},
        refPrice: '12.00',
        unit: '件',
        cost: '7.00',
        currency: 'USD',
        sourceDevId: 'dev-own',
        sourceVersionId: 'ver-own',
        fileIds: [],
        note: '',
        createdAt: '2026-10-03T00:00:00.000Z',
        updatedAt: '2026-10-03T00:00:00.000Z',
      },
      {
        id: 'prod-other',
        sku: 'SKU-OTHER',
        name: '他人客户专属成衣',
        category: 'garment',
        status: 'active',
        season: 'SS27',
        supplierId: '',
        supplierCode: '',
        composition: '100% Cotton',
        specification: 'M',
        color: 'Black',
        specs: {},
        refPrice: '15.00',
        unit: '件',
        cost: '8.00',
        currency: 'USD',
        sourceDevId: 'dev-other',
        sourceVersionId: 'ver-other',
        fileIds: [],
        note: '',
        createdAt: '2026-10-03T00:00:00.000Z',
        updatedAt: '2026-10-03T00:00:00.000Z',
      },
    ];

    let liveRevision = 7;
    const executeCalls: Array<{ command: any; options: any }> = [];
    let attempt = 0;
    const run = vi.fn(async (command: any, options?: any) => {
      executeCalls.push({ command, options });
      attempt += 1;
      if (attempt === 1) {
        liveRevision = 12;
        const err: any = new Error('版本冲突，请重试');
        err.code = 'REVISION_CONFLICT';
        err.status = 409;
        throw err;
      }
      return { revision: 13, result: { id: 'q-own', orderId: 'ord-new-1' } };
    });

    const wsMock: any = {
      workspace: {
        id: 'ws-1',
        revision: 7,
        access: { manageableCustomerIds: ['c-own', 'c-held', 'c-arch'] },
        members: [{ id: 'u-1', name: 'Sales A', role: 'sales', groups: ['garment'] }],
      },
      state,
      saving: false,
      pending: false,
      pendingCreate: false,
      loading: false,
      getLiveRevision: () => liveRevision,
      run,
      execute: run,
    };
    vi.spyOn(workspaceRuntime, 'useMistWorkspace').mockReturnValue(wsMock);
    vi.spyOn(workspaceRuntime, 'useOptionalMistWorkspace').mockReturnValue(wsMock);

    mountNode(
      <MistRoot>
        <ToastProvider>
          <Nav.Provider value={makeNavValue({ view: 'orders' })}>
            <OrderSourceDialog open onClose={() => {}} type="garment" canWrite workspaceRevision={7} />
          </Nav.Provider>
        </ToastProvider>
      </MistRoot>,
    );

    const quoteCardBtn = Array.from(document.body.querySelectorAll('button')).find(b => b.textContent?.includes('从报价转单'));
    expect(quoteCardBtn).toBeTruthy();
    act(() => {
      quoteCardBtn!.click();
    });
    expect(document.body.textContent).toContain('QT-2026-001');
    expect(document.body.textContent).not.toContain('QT-2026-002');

    const pickQuoteBtn = Array.from(document.body.querySelectorAll('button')).find(b => b.textContent?.includes('QT-2026-001'));
    expect(pickQuoteBtn).toBeTruthy();
    act(() => {
      pickQuoteBtn!.click();
    });
    const dueInput = document.body.querySelector('input[aria-label="订单交期"]') as HTMLInputElement | null;
    expect(dueInput).toBeTruthy();
    act(() => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
      setter?.call(dueInput!, '2026-12-20');
      dueInput!.dispatchEvent(new Event('input', { bubbles: true }));
      dueInput!.dispatchEvent(new Event('change', { bubbles: true }));
    });
    const ownerSelect = document.body.querySelector('select[aria-label="负责人"]') as HTMLSelectElement | null;
    if (ownerSelect && !ownerSelect.value) {
      act(() => {
        Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')?.set?.call(ownerSelect, 'u-1');
        ownerSelect.dispatchEvent(new Event('change', { bubbles: true }));
      });
    }
    const submitBtn = Array.from(document.body.querySelectorAll('button')).find(b => b.textContent?.includes('转为订单草稿'));
    expect(submitBtn).toBeTruthy();
    await act(async () => {
      submitBtn!.click();
    });
    expect(executeCalls).toHaveLength(1);
    expect(executeCalls[0].options?.expectedRevision).toBe(7);

    // Retry immediately without closing dialog: must send refreshed expectedRevision 12!
    const retryBtn = Array.from(document.body.querySelectorAll('button')).find(b => b.textContent?.includes('转为订单草稿'));
    await act(async () => {
      retryBtn!.click();
    });
    expect(executeCalls).toHaveLength(2);
    expect(executeCalls[1].options?.expectedRevision).toBe(12);
  });

  it('BT1-03: ProductProfile disables reorder/quote on customer-initiated products whose customer is held or out-of-scope', () => {
    mockSession();
    const state = makeWorkspaceState();
    const heldProduct = {
      id: 'prod-held',
      sku: 'SKU-HELD',
      name: '冻结客户专属夹克',
      category: 'garment' as const,
      status: 'active' as const,
      season: 'SS27',
      supplierId: '',
      supplierCode: '',
      composition: '100% Nylon',
      specification: 'L',
      color: 'Navy',
      specs: {},
      refPrice: '28.00',
      unit: '件',
      cost: '16.00',
      currency: 'USD',
      sourceDevId: 'dev-held',
      sourceVersionId: 'ver-held',
      fileIds: [],
      note: '',
      createdAt: '2026-10-03T00:00:00.000Z',
      updatedAt: '2026-10-03T00:00:00.000Z',
    };
    state.market.products = [heldProduct];

    const wsMock: any = {
      workspace: { id: 'ws-1', revision: 3, access: { manageableCustomerIds: ['c-own', 'c-held', 'c-arch'] } },
      state,
      saving: false,
      pending: false,
      pendingCreate: false,
      loading: false,
      getLiveRevision: () => 3,
      run: vi.fn(),
      execute: vi.fn(),
      fileUrl: () => '/api/files/f-1',
    };
    vi.spyOn(workspaceRuntime, 'useMistWorkspace').mockReturnValue(wsMock);
    vi.spyOn(workspaceRuntime, 'useOptionalMistWorkspace').mockReturnValue(wsMock);

    mountNode(
      <MistRoot>
        <ToastProvider>
          <Nav.Provider value={makeNavValue({ view: 'products' })}>
            <ProductProfile product={heldProduct as any} />
          </Nav.Provider>
        </ToastProvider>
      </MistRoot>,
    );

    const reorderBtn = Array.from(document.body.querySelectorAll('button')).find(b => b.textContent?.includes('复购下单')) as HTMLButtonElement | undefined;
    const quoteBtn = Array.from(document.body.querySelectorAll('button')).find(b => b.textContent?.includes('加入报价')) as HTMLButtonElement | undefined;
    expect(reorderBtn).toBeTruthy();
    expect(quoteBtn).toBeTruthy();
    expect(reorderBtn!.disabled).toBe(true);
    expect(quoteBtn!.disabled).toBe(true);
  });

  it('BT1-04: MarketingPage disables "从客户发起开发" when campaign lead customer is out-of-scope', () => {
    mockSession();
    const state = makeWorkspaceState();
    state.market.campaigns = [
      {
        id: 'camp-1',
        code: 'MKT-2026-001',
        name: '秋冬季推介',
        type: '邮件',
        seasonId: '',
        showId: '',
        startDate: '2026-10-01',
        endDate: '2026-10-31',
        target: '北美品牌',
        budget: '1000',
        actualCost: '500',
        currency: 'USD',
        status: 'Active',
        owner: 'Sales A',
        productIds: [],
        fileIds: [],
        note: '',
        createdAt: '2026-10-01T00:00:00.000Z',
        updatedAt: '2026-10-01T00:00:00.000Z',
      },
    ];
    state.market.leads = [
      {
        id: 'lead-out',
        name: 'Buyer B',
        company: '他人客户B',
        email: 'buyer-b@example.test',
        phone: '',
        demand: '春季外套打样',
        source: 'campaign',
        parentId: 'camp-1',
        customerId: 'c-other',
        status: 'Converted',
        followUpDate: '2026-10-20',
        estimatedValue: '5000',
        actualValue: '5000',
        currency: 'USD',
        convertedAt: '2026-10-05T00:00:00.000Z',
        fileIds: [],
        note: '',
        createdAt: '2026-10-01T00:00:00.000Z',
        updatedAt: '2026-10-05T00:00:00.000Z',
      },
    ];

    const wsMock: any = {
      workspace: {
        id: 'ws-1',
        revision: 4,
        access: { manageableCustomerIds: ['c-own'] },
        members: [{ id: 'u-1', name: 'Sales A', role: 'sales', groups: ['garment'] }],
      },
      state,
      saving: false,
      pending: false,
      pendingCreate: false,
      loading: false,
      getLiveRevision: () => 4,
      run: vi.fn(),
      execute: vi.fn(),
    };
    vi.spyOn(workspaceRuntime, 'useMistWorkspace').mockReturnValue(wsMock);
    vi.spyOn(workspaceRuntime, 'useOptionalMistWorkspace').mockReturnValue(wsMock);

    mountNode(
      <MistRoot>
        <ToastProvider>
          <Nav.Provider value={makeNavValue({ view: 'marketing', section: 'campaign-leads:camp-1', id: 'lead-out' })}>
            <MarketingPage />
          </Nav.Provider>
        </ToastProvider>
      </MistRoot>,
    );

    const devBtn = Array.from(document.body.querySelectorAll('button')).find(b => b.textContent?.includes('从客户发起开发')) as HTMLButtonElement | undefined;
    expect(devBtn).toBeTruthy();
    expect(devBtn!.disabled).toBe(true);
  });

  it('BT1-08: ClaimRepairWork refreshes expectedRevision ONLY on 409 REVISION_CONFLICT and preserves snapshot revision on 422 validation errors', async () => {
    mockSession(['qc:inspect', 'qc:garment_chain:write']);
    const state = makeWorkspaceState();
    const claim: any = {
      id: 'clm-1',
      code: 'CLM-26-001',
      orderId: 'ord-1',
      invoiceId: 'inv-1',
      state: 'Open',
      fileIds: ['f-1'],
      dispositions: [{ id: 'disp-1', kind: 'Repair', state: 'Executed', amount: 0, quantity: 10, fileIds: ['f-1'] }],
    };
    const goods: any = {
      id: 'cg-1',
      claimId: 'clm-1',
      dispositionId: 'disp-1',
      destination: 'Repair',
      state: 'Repairing',
      quantity: 10,
      receivedQuantity: 10,
      unit: '件',
      returnReceiptId: 'rt-1',
      repairs: [
        {
          id: 'job-1',
          receivedEventId: 'rec-1',
          stockId: 'stk-1',
          batchNumber: 'BATCH-01',
          quantity: 10,
          unit: '件',
          domain: 'garment',
          warehouseId: 'wh-co',
          place: '公司主仓 · A-01',
          supplierId: 'sup-1',
          supplierName: '测试成衣厂',
          technician: '张师傅',
          completedAt: '2026-10-12',
          basis: '完成拆线重缝',
          fileIds: ['f-1'],
          at: '2026-10-12T00:00:00.000Z',
          actorId: 'u-1',
          actor: 'Sales A',
        },
      ],
      repairDispatches: [],
      events: [],
    };
    state.platform.claims = [claim];
    state.platform.claimGoods = [goods];

    let liveRev = 20;
    const seenRevisions: Array<number | undefined> = [];
    let callIdx = 0;
    const command = vi.fn(async (_cmd: any, opts?: { expectedRevision?: number }) => {
      seenRevisions.push(opts?.expectedRevision);
      callIdx += 1;
      if (callIdx === 1) {
        // 422 validation error while background revision jumps to 25 — MUST NOT advance openedRevision!
        liveRev = 25;
        const valErr: any = new Error('复检记录格式有误');
        valErr.code = 'VALIDATION';
        valErr.status = 422;
        throw valErr;
      }
      if (callIdx === 2) {
        // Second call still sends original 20, hits real 409 conflict while liveRev is 26 — MUST self-heal to 26!
        liveRev = 26;
        const conflictErr: any = new Error('数据已更新，请重试');
        conflictErr.code = 'REVISION_CONFLICT';
        conflictErr.status = 409;
        throw conflictErr;
      }
      return { revision: 27, result: { id: 'qc-1' } };
    });

    const wsMock: any = {
      workspace: { id: 'ws-1', revision: 20 },
      state,
      saving: false,
      pending: false,
      pendingCreate: false,
      loading: false,
      getLiveRevision: () => liveRev,
    };
    vi.spyOn(workspaceRuntime, 'useMistWorkspace').mockReturnValue(wsMock);
    vi.spyOn(workspaceRuntime, 'useOptionalMistWorkspace').mockReturnValue(wsMock);

    let capturedSpec: ModuleEditorSpec | null = null;
    mountNode(
      <MistRoot>
        <ToastProvider>
          <Nav.Provider value={makeNavValue({ view: 'claims' })}>
            <ClaimRepairWork
              goods={goods}
              state={state}
              busy={false}
              canInspect={() => true}
              openEditor={spec => {
                capturedSpec = spec;
              }}
              command={command as any}
            />
          </Nav.Provider>
        </ToastProvider>
      </MistRoot>,
    );

    const inspectBtn = Array.from(document.body.querySelectorAll('button')).find(b => b.textContent?.includes('登记复检'));
    expect(inspectBtn).toBeTruthy();
    act(() => {
      inspectBtn!.click();
    });
    expect(capturedSpec).toBeTruthy();

    const formValues = { batch: 'BATCH-01 · 10 件', result: 'pass', checkedAt: '2026-10-13', basis: '全检合格', fileId: 'f-1' };

    // Attempt 1 -> 422 validation error (must NOT advance from 20)
    await expect(capturedSpec!.submit(formValues as any)).rejects.toThrow(/复检记录格式有误/);
    expect(seenRevisions[0]).toBe(20);

    // Attempt 2 -> sends 20, receives 409 REVISION_CONFLICT (heals to 26)
    await expect(capturedSpec!.submit(formValues as any)).rejects.toThrow(/数据已更新/);
    expect(seenRevisions[1]).toBe(20);

    // Attempt 3 -> sends healed 26 and succeeds!
    await expect(capturedSpec!.submit(formValues as any)).resolves.toMatchObject({ revision: 27 });
    expect(seenRevisions[2]).toBe(26);
  });

  it('BT1-09: MailReviewPanel detects swallowed-null 409 conflicts via getLastExecFailure and refreshes submitRevisionRef on immediate retry', async () => {
    mockSession();
    const state = makeWorkspaceState();
    let liveRev = 30;
    let failureSnapshot: ExecFailureSnapshot = { seq: 0, message: '' };
    const execRevisions: Array<number | undefined> = [];
    let attempt = 0;

    const exec = vi.fn(async (_command: any, _done?: string, expectedRevision?: number) => {
      execRevisions.push(expectedRevision);
      attempt += 1;
      if (attempt === 1) {
        liveRev = 35;
        failureSnapshot = {
          seq: failureSnapshot.seq + 1,
          message: '他人刚刚更新了邮件状态，请重试',
          conflict: true,
          refreshedRevision: 35,
        };
        return null;
      }
      return { revision: 36, result: { id: 'mail-1' } };
    });

    const wsMock: any = {
      workspace: { id: 'ws-1', revision: 30 },
      state,
      mail: { analyze: vi.fn() },
      saving: false,
      pending: false,
      pendingCreate: false,
      loading: false,
      getLiveRevision: () => liveRev,
      run: vi.fn(),
      execute: vi.fn(),
    };
    vi.spyOn(workspaceRuntime, 'useMistWorkspace').mockReturnValue(wsMock);
    vi.spyOn(workspaceRuntime, 'useOptionalMistWorkspace').mockReturnValue(wsMock);

    const message: any = {
      id: 'mail-1',
      accountId: 'acc-1',
      folder: 'inbox',
      subject: 'PO Confirmation',
      from: 'buyer@example.test',
      to: ['sales-a@example.test'],
      at: '2026-10-12T10:00:00.000Z',
      unread: false,
      flagged: false,
      body: 'Please confirm PO-100',
      attachments: [],
      links: [{ kind: 'customer', id: 'c-own' }],
      submissions: [],
      extracted: [{ field: 'PO', value: 'PO-100' }],
      analysis: {
        id: 'ana-1',
        category: '订单确认',
        summary: '客户确认订单条款',
        fields: [{ id: 'fld-1', field: 'PO', value: 'PO-100', quote: 'PO-100' }],
        warnings: [],
        attachmentCount: 0,
        truncated: false,
        analyzedAt: '2026-10-12T10:05:00.000Z',
      },
      extractionReview: {
        id: 'rev-1',
        analysisId: 'ana-1',
        category: '订单确认',
        fields: [{ id: 'fld-1', field: 'PO', value: 'PO-100', quote: 'PO-100' }],
        note: '已复核',
        actor: 'Sales A',
        at: '2026-10-12T10:06:00.000Z',
      },
    };

    mountNode(
      <MistRoot>
        <ToastProvider>
          <Nav.Provider value={makeNavValue({ view: 'emails' })}>
            <MailReviewPanel
              message={message}
              state={state}
              can
              locked={false}
              getLastExecFailure={() => failureSnapshot}
              exec={exec}
              onOpen={() => {}}
            />
          </Nav.Provider>
        </ToastProvider>
      </MistRoot>,
    );

    const targetSelect = document.body.querySelector('select[aria-label="提交到业务对象"]') as HTMLSelectElement | null;
    expect(targetSelect).toBeTruthy();
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')?.set?.call(targetSelect!, 'customer:c-own');
      targetSelect!.dispatchEvent(new Event('change', { bubbles: true }));
    });

    const submitExtractionBtn = Array.from(document.body.querySelectorAll('button')).find(b => b.textContent?.includes('提交到业务对象'));
    expect(submitExtractionBtn).toBeTruthy();

    await act(async () => {
      submitExtractionBtn!.click();
    });
    expect(execRevisions).toEqual([30]);

    const retryBtn = Array.from(document.body.querySelectorAll('button')).find(b => b.textContent?.includes('提交到业务对象'));
    await act(async () => {
      retryBtn!.click();
    });
    expect(execRevisions).toEqual([30, 35]);
  });
});
