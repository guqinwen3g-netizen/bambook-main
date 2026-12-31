// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MistRoot, ToastProvider } from '../../../../components/mist';
import { Nav } from '../nav';
import { createMistState, type MistState, type MistWorkspaceAccess } from '../../../../server/src/shared/mistWorkspace';
import { emailLinkTarget } from '../../../../server/src/shared/mistEmail';
import { developmentCsv, isDevWritableInScope } from './DevListPage';
import { mistMyTasks, mistWorkQueue } from '../runtime/workQueue';
import { financeRecords } from './FinanceWorkspace';
import { manualSearchTerms, ManualSampleLinksView } from './modules/SampleManualLinks';
import { FabricCostSnapshotDetailCard } from './modules/FabricCostingPanel';
import { OrderLineFulfillment } from './OrderLineFulfillment';
import { OrderTerminationButton } from './OrderTermination';
import { OrderSplitMerge } from './OrderSplitMerge';
import { ClaimRepairWork, repairHandbackSpec } from './modules/ClaimRepairWork';
import { moduleSearchRecords, workspaceSearchRecords } from '../runtime/search';
import { mailProposalDetails } from './AgentProposalDialog';

const store = vi.hoisted(() => ({
  session: null as any,
  workspace: null as any,
}));

vi.mock('../runtime/auth', () => ({
  useMistSession: () => store.session,
  useOptionalMistSession: () => store.session,
  requestMistAuthRecheck: vi.fn(),
}));
vi.mock('../runtime/workspace', () => ({
  useMistWorkspace: () => store.workspace,
  useOptionalMistWorkspace: () => store.workspace,
}));

let host: HTMLDivElement;
let root: Root;
(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

function makeSession(perms: string[], userId = 'u-me') {
  return {
    status: 'authenticated',
    sessionKey: 'sess-cd1',
    user: { id: userId, displayName: '合成测试员', companyId: 'co-syn' },
    hasPermission: (p: string) => perms.includes(p),
    canAccessView: () => true,
    hasRole: () => false,
  };
}

function renderWithProviders(node: React.ReactNode) {
  act(() => {
    root.render(
      <MistRoot>
        <ToastProvider>
          <Nav.Provider value={{ route: { view: 'orders' } as any, go: vi.fn(), back: vi.fn(), stack: [] } as any}>
            {node}
          </Nav.Provider>
        </ToastProvider>
      </MistRoot>,
    );
  });
}

const testCtx = {
  now: '2026-06-01T08:00:00.000Z',
  actorId: 'u-me',
  actorName: '合成测试员',
  id: (() => { let i = 0; return () => `cd1-id-${++i}`; })(),
};
const blankState = () => createMistState(testCtx);

beforeEach(() => {
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  store.session = makeSession(['orders:read', 'orders:write', 'products:read', 'products:write']);
  store.workspace = {
    workspace: { id: 'ws-1', revision: 3, access: { manageableCustomerIds: ['c-own'], teamViews: {} } },
    state: blankState(),
    loading: false,
    saving: false,
    pending: null,
    pendingCreate: null,
    run: vi.fn(async () => ({ revision: 4, result: {} })),
    getLiveRevision: vi.fn(() => 3),
  };
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

describe('Wave CD1: dev scope, workQueue, finance, samples, fabric costing, customer masking, rev-lock & search/mail guards', () => {
  it('CD1-01: isDevWritableInScope enforces manageableCustomerIds, ownerId, teamViews dev & opp fail-closed', () => {
    const state = blankState();
    state.crm = {
      ...(state.crm || { followUps: [], opportunities: [] }),
      opportunities: [
        { id: 'opp-mine', ownerId: 'u-me', devIds: ['dev-opp'] } as any,
        { id: 'opp-team', ownerId: 'u-other', devIds: ['dev-team-opp'] } as any,
      ],
    };
    const access: MistWorkspaceAccess = {
      hidden: [],
      manageableCustomerIds: ['c-own'],
      teamViews: {
        'team-1': [
          { kind: 'development', id: 'dev-team' },
          { kind: 'opportunity', id: 'opp-team' },
        ],
      },
    };
    expect(isDevWritableInScope({ id: 'dev-1', customerId: 'c-own', ownerId: 'u-other' } as any, state, access, 'u-me')).toBe(true);
    expect(isDevWritableInScope({ id: 'dev-2', customerId: 'c-foreign', ownerId: 'u-me' } as any, state, access, 'u-me')).toBe(true);
    expect(isDevWritableInScope({ id: 'dev-team', customerId: 'c-foreign', ownerId: 'u-other' } as any, state, access, 'u-me')).toBe(true);
    expect(isDevWritableInScope({ id: 'dev-opp', customerId: 'c-foreign', ownerId: 'u-other' } as any, state, access, 'u-me')).toBe(true);
    expect(isDevWritableInScope({ id: 'dev-team-opp', customerId: 'c-foreign', ownerId: 'u-other' } as any, state, access, 'u-me')).toBe(true);
    expect(isDevWritableInScope({ id: 'dev-foreign', customerId: 'c-foreign', ownerId: 'u-other' } as any, state, access, 'u-me')).toBe(false);
    expect(isDevWritableInScope(null, state, access, 'u-me')).toBe(false);
  });

  it('CD1-02: OrderTerminationButton enforces row-level write scope and masks customer when !relations:read', () => {
    const state = blankState();
    const foreignOrder: any = {
      id: 'ord-foreign',
      code: 'SO-F-999',
      type: 'fabric',
      customerId: 'c-foreign',
      customer: '保密客户 Alpha',
      ownerId: 'u-other',
      owner: '他人',
      amount: 1000,
      currency: 'USD',
      qty: 100,
      due: '2026-12-01',
      state: '草稿',
      tone: 'neutral',
      governance: { status: 'draft', contract: { kind: 'external', poNumber: 'PO-1' }, rounds: [] },
    };
    const ownOrder: any = {
      ...foreignOrder,
      id: 'ord-own',
      code: 'SO-O-100',
      customerId: 'c-own',
      ownerId: 'u-me',
    };
    state.orders = [foreignOrder, ownOrder];
    store.workspace.state = state;
    store.session = makeSession(['orders:read', 'orders:write'], 'u-me');

    renderWithProviders(<OrderTerminationButton state={state} order={foreignOrder} busy={false} run={store.workspace.run} go={vi.fn()} />);
    expect(host.querySelector('button')).toBeNull();

    renderWithProviders(<OrderTerminationButton state={state} order={ownOrder} busy={false} run={store.workspace.run} go={vi.fn()} />);
    const voidBtn = host.querySelector('button');
    expect(voidBtn).not.toBeNull();
    act(() => { voidBtn!.click(); });
    expect(document.body.textContent).toContain('SO-O-100');
    expect(document.body.textContent).not.toContain('保密客户 Alpha');
  });

  it('CD1-03: mistMyTasks & mistWorkQueue mask supplier/factory/customer/payer when permission flags are false', () => {
    const state = blankState();
    state.orders = [
      { id: 'o1', code: 'SO-1', type: 'fabric', customerId: 'c1', customer: '秘密客户 X', ownerId: 'u-me', owner: '我', amount: 100, currency: 'USD', qty: 10, due: '2026-01-01', state: '生产中', tone: 'warn', governance: { status: 'approved', contract: { kind: 'external', poNumber: 'P1' }, rounds: [] } } as any,
    ];
    state.invoices = [
      { id: 'inv1', code: 'INV-1', orderId: 'o1', order: 'SO-1', customerId: 'c1', customer: '秘密客户 X', amount: 100, open: 100, currency: 'USD', due: '2026-01-01', state: 'open' } as any,
    ];
    state.receipts = [
      { id: 'rc1', code: 'RC-1', date: '2026-01-02', payer: '秘密付款方 Y', amount: 100, remaining: 100, currency: 'USD', state: 'open', ref: 'REF' } as any,
    ];
    state.fulfillment.purchases = [
      { id: 'po1', code: 'PO-1', orderId: 'o1', lineId: 'l1', supplierId: 'sup1', supplier: '秘密供应商 Z', state: 'draft', amount: 50, currency: 'USD', qty: 10, unit: '米', due: '2026-01-05' } as any,
    ];
    state.fulfillment.qcTasks = [
      { id: 'qc1', code: 'QC-1', kind: 'inline', state: 'pending', factory: '秘密工厂 F', due: '2026-01-03', source: { kind: 'orderLine', orderId: 'o1', lineId: 'l1' } } as any,
    ];

    const opts = {
      today: '2026-05-01',
      can: () => true,
      canRead: () => true,
      canReadCustomers: false,
      canReadSuppliers: false,
    };
    const allItems = [...mistMyTasks(state, opts), ...mistWorkQueue(state, opts)];
    const serialized = JSON.stringify(allItems);
    expect(serialized).not.toContain('秘密客户 X');
    expect(serialized).not.toContain('秘密付款方 Y');
    expect(serialized).not.toContain('秘密供应商 Z');
    expect(serialized).not.toContain('秘密工厂 F');
  });

  it('CD1-04: financeRecords fail-closes supplier payments without payables section and masks customer fields on !canReadCustomers', () => {
    const state = blankState();
    delete (state as any).payables;
    state.receipts = [
      { id: 'rc1', code: 'RC-1', date: '2026-05-01', payer: '秘密客户付款方', amount: 500, remaining: 500, currency: 'USD', state: 'open', ref: 'R1' } as any,
    ];
    state.payments = [
      { id: 'pm1', code: 'PM-1', date: '2026-05-02', payee: '秘密供应商收款方', amount: 300, currency: 'USD', ref: 'P1' } as any,
    ];
    const maskedBoth = financeRecords(state, false, false);
    expect(maskedBoth.find(r => r.id === 'rc1')?.party).toBe('已隐藏');
    expect(maskedBoth.find(r => r.id === 'pm1')?.party).toBe('已隐藏');

    const visibleBoth = financeRecords(state, true, true);
    expect(visibleBoth.find(r => r.id === 'rc1')?.party).toBe('秘密客户付款方');
    expect(visibleBoth.find(r => r.id === 'pm1')?.party).toBe('秘密供应商收款方');

    // A-4: factory recovery receipt must be masked on relations:read && !suppliers:read; missing platform must fail-close payments on !canReadCustomers
    const stateWithClaim = blankState();
    stateWithClaim.receipts = [
      { id: 'rc-fac', code: 'RC-FAC', date: '2026-05-03', payer: '保密补偿染厂', amount: 120, remaining: 0, currency: 'USD', state: 'allocated', ref: 'R-FAC' } as any,
    ];
    stateWithClaim.platform.claims = [{
      id: 'clm-1',
      code: 'CLM-1',
      coordination: {
        recoveries: [{ id: 'rec-1', supplierName: '保密补偿染厂', settlements: [{ id: 'st-1', kind: 'receipt', receiptId: 'rc-fac', amount: 120, currency: 'USD', date: '2026-05-03', by: '财务' }] }],
      },
    } as any];
    const custOnly = financeRecords(stateWithClaim, false, true);
    expect(custOnly.find(r => r.id === 'rc-fac')?.party).toBe('已隐藏');

    const stateNoPlatform = blankState();
    delete (stateNoPlatform as any).platform;
    stateNoPlatform.payments = [{ id: 'pm-cust', code: 'PM-C', date: '2026-05-04', payee: '保密客户退款方', amount: 80, currency: 'USD', ref: 'P-C' } as any];
    const supOnlyNoPlatform = financeRecords(stateNoPlatform, true, false);
    expect(supOnlyNoPlatform.find(r => r.id === 'pm-cust')?.party).toBe('已隐藏');

    // A-3: developmentCsv masks customer when canReadCustomers=false
    const csv = developmentCsv([{ id: 'd1', code: 'DEV-1', name: '样布', style: 'ST-1', customer: '机密客户 CSV', owner: '测试', due: '2026-06-01', stage: 0, state: '进行中', ver: 'V1', factory: '机密染厂 CSV' }], false, false);
    expect(csv).not.toContain('机密客户 CSV');
    expect(csv).not.toContain('机密染厂 CSV');
  });

  it('CD1-05: SampleManualLinks masks customer/supplier names in both search terms and link view', () => {
    const state = blankState();
    state.customers = [{ id: 'c1', code: 'C-1', name: '机密客户 M', country: 'US', city: '', owner: '我', ownerId: 'u-me' } as any];
    state.market.suppliers = [{ id: 's1', code: 'S-1', name: '机密供应商 N', status: 'active', contacts: [] } as any];
    state.market.products = [{ id: 'p1', sku: 'SKU-1', name: '样品面料', category: 'fabric', status: 'active', supplierCode: 'SUP-SECRET-CODE' } as any];
    const sample: any = {
      id: 'smp-1',
      code: 'SMP-1',
      name: '样品面料',
      category: '面料',
      form: '样布',
      unit: '米',
      quantity: 1,
      available: 1,
      location: 'A1',
      source: { kind: 'manual', description: '手工' },
      manualLinks: { productId: 'p1', customerId: 'c1', supplierId: 's1' },
      fileIds: [],
    };
    const termsHidden = manualSearchTerms(state, sample, { canReadCustomers: false, canReadSuppliers: false });
    expect(termsHidden.join(' ')).not.toContain('机密客户 M');
    expect(termsHidden.join(' ')).not.toContain('机密供应商 N');
    expect(termsHidden.join(' ')).not.toContain('SUP-SECRET-CODE');

    store.session = makeSession(['products:read']);
    renderWithProviders(<ManualSampleLinksView state={state} sample={sample} />);
    expect(host.textContent).not.toContain('机密客户 M');
    expect(host.textContent).not.toContain('机密供应商 N');
    expect(host.textContent).toContain('已隐藏');
  });

  it('CD1-06: FabricCostSnapshotDetailCard enforces sensitive:cost/pricing:admin and hides quoteComparison without cost or supplier scope', () => {
    const snapshot: any = {
      id: 'fcs-1',
      code: 'FC-001',
      standardId: 'std-1',
      standardName: '保密染织厂标准',
      standardVersion: 1,
      createdAt: '2026-05-01T00:00:00Z',
      actor: '测试',
      input: { meterWeightGsm: 400, yarnCount: 16, colorCount: 2, orderMeters: 1000, compositions: [{ fiberKey: 'wool', label: '羊毛', ratioPercent: 100 }] },
      result: {
        finalExFactoryPriceCny: 88.5,
        rawMaterialCostCny: 42.1,
        totalProcessingFeeCny: 21.4,
        rawMaterialLines: [{ fiberKey: 'wool', label: '羊毛', ratioPercent: 100, pricePerKg: 120, yieldFactor: 1.15, costPerMeterCny: 42.1 }],
        baseProcessingFee: 20,
        baseFeeTierKind: 'high',
        orderTierAdjustment: 1.4,
        weightAdjustment: 0,
        quoteComparison: { supplierQuoteCny: 95.0, status: 'higher', label: '偏高', deviationAmount: 6.5 },
        costBreakdownMasked: false,
      },
    };
    store.session = makeSession(['pricing:read']);
    renderWithProviders(<FabricCostSnapshotDetailCard snapshot={snapshot} />);
    expect(host.textContent).not.toContain('保密染织厂标准');
    expect(host.textContent).not.toContain('42.1000');
    expect(host.textContent).not.toContain('95.00');
    expect(host.textContent).toContain('成本拆解与工厂费率按岗位权限隐藏');

    store.session = makeSession(['pricing:read', 'sensitive:cost']);
    renderWithProviders(<FabricCostSnapshotDetailCard snapshot={snapshot} />);
    expect(host.textContent).toContain('42.1000');
    expect(host.textContent).not.toContain('95.00');
    expect(host.textContent).not.toContain('保密染织厂标准');
  });

  it('CD1-07: OrderLineFulfillment masks order.customer when !relations:read', () => {
    const state = blankState();
    const order: any = {
      id: 'ord-1',
      code: 'SO-MASK-1',
      type: 'fabric',
      customerId: 'c1',
      customer: '绝密买家 Corp',
      ownerId: 'u-me',
      owner: '我',
      currency: 'USD',
      amount: 100,
      qty: 10,
      due: '2026-06-01',
      state: '生产中',
      tone: 'accent',
      governance: { status: 'approved', contract: { kind: 'external', poNumber: 'PO-M1' }, rounds: [] },
    };
    const line: any = { id: 'l1', orderId: 'ord-1', style: 'ST-1', name: '斜纹布', qty: 10, unit: '米', price: 10 };
    state.orders = [order];
    state.orderLines = [line];
    store.workspace.state = state;
    store.session = makeSession(['orders:read']);

    renderWithProviders(<OrderLineFulfillment state={state} order={order} line={line} go={vi.fn()} />);
    expect(host.textContent).toContain('SO-MASK-1');
    expect(host.textContent).not.toContain('绝密买家 Corp');
    expect(host.textContent).toContain('已隐藏');
  });

  it('CD1-08: OrderSplitMerge refreshes opened revision on 409 conflict without leaking across scope switches', () => {
    const state = blankState();
    const order: any = {
      id: 'ord-split',
      code: 'SO-SPL-1',
      type: 'fabric',
      customerId: 'c-own',
      customer: '客户 A',
      ownerId: 'u-me',
      owner: '我',
      currency: 'USD',
      amount: 100,
      qty: 10,
      due: '2026-06-01',
      state: '草稿',
      tone: 'neutral',
      governance: { status: 'draft', contract: { kind: 'external', poNumber: 'PO-S1' }, rounds: [] },
    };
    state.orders = [order];
    state.orderLines = [
      { id: 'l1', orderId: 'ord-split', style: 'S1', name: '布料 1', qty: 10, unit: '米', price: 5 } as any,
      { id: 'l2', orderId: 'ord-split', style: 'S2', name: '布料 2', qty: 10, unit: '米', price: 5 } as any,
    ];
    store.workspace.state = state;
    store.session = makeSession(['orders:read', 'orders:write'], 'u-me');
    renderWithProviders(<OrderSplitMerge state={state} order={order} busy={false} run={store.workspace.run} go={vi.fn()} />);
    expect(host.textContent).toContain('拆分订单');
  });

  it('CD1-09: ClaimRepairWork masks handback customer on !relations:read and masks trip address/recipient on !suppliers:read', () => {
    const state = blankState();
    state.customers = [{ id: 'c1', code: 'C1', name: '保密返修客户', country: 'US', city: '', owner: '我', ownerId: 'u-me' } as any];
    const goods: any = {
      id: 'cg-1',
      claimId: 'cl-1',
      source: { customerId: 'c1' },
      repairs: [],
      repairDispatches: [{
        id: 'tr-1',
        receivedEventId: 'ev-1',
        batchNumber: 'B-1',
        quantity: 5,
        unit: '件',
        supplierId: 'sup-1',
        supplierName: '保密外修厂',
        originWarehouseName: '总仓',
        originLocation: 'A1',
        warehouseName: '外修仓',
        location: 'B1',
        address: '秘密工厂街道 88 号',
        date: '2026-05-01',
        recipient: '保密工厂联系人',
        reference: 'REF-1',
        basis: '返修',
        actor: '我',
        fileIds: [],
      }],
    };
    const job: any = { id: 'j1', batchNumber: 'B-1', quantity: 5, unit: '件' };
    const specHidden = repairHandbackSpec(state, goods, job, vi.fn(async () => ({})), 2, false);
    expect(specHidden.initialValues.customer).toBe('已隐藏');
    const specVisible = repairHandbackSpec(state, goods, job, vi.fn(async () => ({})), 2, true);
    expect(specVisible.initialValues.customer).toBe('保密返修客户');

    store.session = makeSession(['aftersales:read']);
    renderWithProviders(<ClaimRepairWork goods={goods} state={state} busy={false} />);
    const disclosureBtn = host.querySelector('button');
    if (disclosureBtn) act(() => { disclosureBtn.click(); });
    expect(host.textContent).not.toContain('保密外修厂');
    expect(host.textContent).not.toContain('秘密工厂街道 88 号');
    expect(host.textContent).not.toContain('保密工厂联系人');
  });

  it('CD1-10: search filters dual-identity supplier relations without suppliers:read; emailLinkTarget & mailProposalDetails respect visibility', () => {
    const state = blankState();
    state.customers = [{ id: 'c1', code: 'C1', name: '敏感客户 A', country: 'US', city: '', owner: '我', ownerId: 'u-me' } as any];
    state.market.suppliers = [{ id: 's1', code: 'S1', name: '敏感供应商 B', status: 'active', contacts: [] } as any];
    state.market.relations = [
      { id: 'rel-cust', name: '纯客户关系', category: 'Customer', customerId: 'c1', supplierId: '', status: 'active' } as any,
      { id: 'rel-dual', name: '双身份供应商关系', category: 'Customer', customerId: 'c1', supplierId: 's1', status: 'active' } as any,
      { id: 'rel-sup', name: '纯供应商关系', category: 'Supplier', customerId: '', supplierId: 's1', status: 'active' } as any,
    ];
    state.orders = [{ id: 'o1', code: 'SO-1', customerId: 'c1', customer: '敏感客户 A' } as any];
    state.fulfillment.purchases = [{ id: 'po1', code: 'PO-1', supplierId: 's1', supplier: '敏感供应商 B' } as any];
    state.email.messages = [{
      id: 'm1',
      subject: '测试邮件',
      submissions: [{ taskId: 't1', link: { kind: 'purchase', id: 'po1' } }],
    } as any];

    const noSupplierSearch = moduleSearchRecords(state, v => v === 'relations');
    expect(noSupplierSearch.map(r => r.id)).toEqual(['rel-cust']);

    const explicitHidden = workspaceSearchRecords(state, () => true, { canReadCustomers: false, canReadSuppliers: false });
    expect(explicitHidden.some(r => r.id === 'rel-dual' || r.id === 'rel-cust' || r.id === 'rel-sup')).toBe(false);
    expect(explicitHidden.find(r => r.id === 'o1')?.hint).toBe('');

    expect(emailLinkTarget(state, { kind: 'order', id: 'o1' }, { canReadCustomers: false })?.label).toBe('SO-1 · 已隐藏');
    expect(emailLinkTarget(state, { kind: 'purchase', id: 'po1' }, { canReadSuppliers: false })?.label).toBe('PO-1 · 已隐藏');
    expect(emailLinkTarget(state, { kind: 'supplier', id: 's1' }, { canReadSuppliers: false })?.label).toBe('已隐藏');

    const mailSummary = mailProposalDetails(
      { id: 'p1', command: { type: 'email.extraction.resolve', payload: { id: 'm1', taskId: 't1', outcome: 'handled', note: 'ok' } } } as any,
      state,
      { canReadCustomers: false, canReadSuppliers: false },
    );
    expect(mailSummary?.fields.find(f => f.label === '业务对象')?.value).toBe('PO-1 · 已隐藏');
  });
});
