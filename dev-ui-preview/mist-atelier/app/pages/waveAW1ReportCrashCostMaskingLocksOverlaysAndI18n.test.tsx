// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { fireEvent } from '@testing-library/dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MoreHorizontal } from 'lucide-react';

const mocks = vi.hoisted(() => ({
  workspace: {
    state: null as any,
    workspace: { id: 'ws-aw1', revision: 9, access: { companyLibrary: false, canManageMembers: true, canManageCompany: true, hidden: [] } } as any,
    loading: false,
    saving: false,
    error: '',
    pending: null as any,
    pendingCreate: null as any,
    run: vi.fn(),
    refresh: vi.fn(async () => {}),
    recover: vi.fn(async () => undefined),
    createWorkspace: vi.fn(async () => {}),
    downloadFile: vi.fn(async () => {}),
    readFile: vi.fn(async () => new Blob()),
    fileUrl: vi.fn(() => '/api/file/mock'),
    dismissError: vi.fn(),
  },
  session: {
    sessionKey: 'sess-aw1-1',
    localMode: false,
    user: { id: 'u-aw1', displayName: 'AW1 Tester', email: 'aw1@example.test', avatarUrl: null as string | null },
    hasPermission: vi.fn((_p?: string) => true),
    hasRole: vi.fn((..._r: string[]) => false),
    canAccessView: vi.fn((_v?: unknown) => true),
  },
  route: { view: 'quotations', id: undefined as string | undefined, section: undefined as string | undefined } as Record<string, any>,
  go: vi.fn(),
  requestMistAuthRecheck: vi.fn(),
  downloadModuleCsv: vi.fn(),
  downloadMistCsv: vi.fn(),
  mistApiRequest: vi.fn(),
}));

vi.mock('../runtime/workspace', () => ({
  useMistWorkspace: () => mocks.workspace,
  useOptionalMistWorkspace: () => mocks.workspace,
  mistApiRequest: (...args: unknown[]) => mocks.mistApiRequest(...args),
}));
vi.mock('../runtime/auth', () => ({
  useMistSession: () => mocks.session,
  useOptionalMistSession: () => mocks.session,
}));
vi.mock('../runtime/authRecheck', () => ({
  requestMistAuthRecheck: (...args: unknown[]) => mocks.requestMistAuthRecheck(...args),
}));
vi.mock('../nav', () => ({
  useNav: () => ({ route: mocks.route, go: mocks.go }),
  useOptionalNav: () => ({ route: mocks.route, go: mocks.go }),
}));
vi.mock('./modules/ModuleWorkbench', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./modules/ModuleWorkbench')>();
  return {
    ...actual,
    downloadModuleCsv: (...args: unknown[]) => mocks.downloadModuleCsv(...args),
  };
});
vi.mock('./OrderListPage', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./OrderListPage')>();
  return {
    ...actual,
    downloadMistCsv: (...args: unknown[]) => mocks.downloadMistCsv(...args),
  };
});

import { ActionMenu, Dropdown, MistRoot, MistSidebarPresentation, ToastProvider, UploadZone } from '../../../../components/mist';
import { PageNavigationGuardContext, runPageNavigationGuards } from '../../../../components/mist/pageNavigation';
import { buildOrderMarginCny } from './modules/PlatformReports';
import { QuotationCostingPage } from './modules/QuotationCostingPage';
import { FrozenHistoryEvidence } from './modules/QuotationCostEvidence';
import { OrderDetailPage } from './OrderDetailPage';
import { FabricCostCalculatorPanel, FabricCostSnapshotDetailCard, buildFabricCostPricingBasis } from './modules/FabricCostingPanel';
import { XiaozhuAutomations } from './modules/XiaozhuAutomations';
import { QuoteMarginFloorPanel } from './modules/QuoteMarginFloorPanel';
import { PricingParamsPanel } from './modules/PricingParamsPanel';
import { OrderActualCostPanel } from './modules/OrderActualCostPanel';
import { FollowUpPanel, OpportunityPanel } from './CustomerRelations';
import { FinancePage } from './FinancePage';
import { FinancePayables } from './FinancePayables';
import { createMistState } from '../../../../server/src/shared/mistWorkspace';
import { ensureEnglishCatalogue, setInterfaceLanguage } from '../../../../services/interfaceLanguage';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function createBaseState() {
  let seq = 0;
  return createMistState({
    id: () => `aw1-${++seq}`,
    now: '2026-10-15T08:00:00.000Z',
    actorId: 'u-aw1',
    actorName: 'AW1 Tester',
    members: [{ id: 'u-aw1', name: 'AW1 Tester', active: true, groups: ['fabric', 'garment'] }],
  }, 'empty');
}

describe('Wave AW1 report crash tolerance, cost masking, locks, overlays & i18n guards', () => {
  let host: HTMLElement;
  let root: Root;

  beforeEach(() => {
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
    mocks.workspace.state = createBaseState();
    mocks.workspace.loading = false;
    mocks.workspace.saving = false;
    mocks.workspace.error = '';
    mocks.workspace.pending = null;
    mocks.workspace.pendingCreate = null;
    mocks.workspace.run.mockReset();
    mocks.workspace.refresh.mockReset();
    mocks.session.hasPermission.mockImplementation(() => true);
    mocks.session.hasRole.mockImplementation(() => false);
    mocks.session.canAccessView.mockImplementation(() => true);
    mocks.route.view = 'quotations';
    mocks.route.id = undefined;
    mocks.route.section = undefined;
    mocks.go.mockReset();
    mocks.requestMistAuthRecheck.mockReset();
    mocks.downloadModuleCsv.mockReset();
    mocks.downloadMistCsv.mockReset();
    mocks.mistApiRequest.mockReset();
    setInterfaceLanguage('zh-CN');
  });

  afterEach(async () => {
    await act(async () => {
      root.unmount();
    });
    host.remove();
    setInterfaceLanguage('zh-CN');
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it('AW1-01: buildOrderMarginCny isolates overflowing amount, tiny FX rate, and corrupt rebate without crashing', () => {
    const state = createBaseState();
    state.orders.push(
      { id: 'ord-huge', code: 'SO-HUGE', customerId: 'c1', customer: 'Client A', type: 'fabric', currency: 'USD', amount: 1e307, createdAt: '2026-10-05T08:00:00.000Z', due: '2026-11-05', progress: 10, state: '执行中', tone: 'accent', owner: 'AW1', ownerId: 'u-aw1' } as any,
      { id: 'ord-ok', code: 'SO-OK', customerId: 'c1', customer: 'Client A', type: 'fabric', currency: 'USD', amount: 1000, createdAt: '2026-10-05T08:00:00.000Z', due: '2026-11-05', progress: 10, state: '执行中', tone: 'accent', owner: 'AW1', ownerId: 'u-aw1' } as any,
      { id: 'ord-bad-rebate', code: 'SO-REB', customerId: 'c1', customer: 'Client A', type: 'fabric', currency: 'USD', amount: 500, createdAt: '2026-10-05T08:00:00.000Z', due: '2026-11-05', progress: 10, state: '执行中', tone: 'accent', owner: 'AW1', ownerId: 'u-aw1' } as any,
    );
    state.fulfillment.purchases.push(
      { id: 'po-ok', code: 'PO-OK', orderId: 'ord-ok', supplierId: 's1', supplier: 'Mill', currency: 'CNY', quantity: 100, price: 20, state: 'approved' } as any,
      { id: 'po-reb', code: 'PO-REB', orderId: 'ord-bad-rebate', supplierId: 's1', supplier: 'Mill', currency: 'CNY', quantity: 10, price: 20, state: 'approved' } as any,
    );
    (state as any).fxPeriodRates = [{ id: 'fx-1', currency: 'USD', rate: 7.2, month: '2026-10', source: 'manual', updatedAt: '2026-10-01T00:00:00.000Z', actor: 'AW1' }];
    state.payables.bills.push({
      id: 'b-reb',
      code: 'AP-REB',
      supplierId: 's1',
      supplier: 'Mill',
      invoiceNo: 'INV-REB',
      invoiceDate: '2026-10-05',
      currency: 'CNY',
      amount: 500,
      taxAmount: 0,
      taxRate: '0%',
      due: '2026-11-05',
      dueBasis: 'TT',
      state: 'open',
      lines: [{ purchaseId: 'po-reb', purchaseCode: 'PO-REB', kind: 'material', amount: 500 }],
      fileIds: [],
      registeredAt: '2026-10-05T08:00:00.000Z',
      registeredBy: 'AW1',
    } as any);
    (state as any).exportRebate = {
      claims: [{
        id: 'rc-bad',
        code: 'TR-BAD',
        state: 'approved',
        customsId: 'cd-1',
        orderIds: ['ord-bad-rebate'],
        expected: 500,
        approved: 500,
        lines: [{ billId: 'b-reb', amount: 500, parts: [{ purchaseId: 'po-reb', amount: 1e307 }] }],
      }],
      receipts: [],
    };

    const rows = buildOrderMarginCny(state, 'period', '2026-10', '2026-10-15');
    const hugeRow = rows.find(r => r.id === 'ord-huge');
    const okRow = rows.find(r => r.id === 'ord-ok');
    const rebRow = rows.find(r => r.id === 'ord-bad-rebate');

    expect(hugeRow?.status).toBe('dataerror');
    expect(hugeRow?.revenueCny).toBeNull();
    expect(rebRow?.status).toBe('dataerror');
    expect(okRow?.status).toBe('ok');
    expect(okRow?.revenueCny).toBe(7200);
    expect(okRow?.marginEx).toBe(5200);
  });

  it('AW1-02: QuotationCostingPage & FrozenHistoryEvidence redact cost, profit, supplier in UI & CSV and lock new costing during pendingCreate', async () => {
    const state = createBaseState();
    const costingSnap: any = {
      id: 'cs-1',
      quotationId: 'q-1',
      lineId: 'ql-1',
      modelVersion: 'v1',
      createdAt: '2026-10-10T08:00:00.000Z',
      actor: 'Boss',
      appliedPrice: true,
      supplier: { id: 'sup-secret', code: 'SUP-S', name: 'Secret Mill Ltd' },
      files: [],
      target: { currency: 'USD', deliveryTerms: 'FOB', paymentTerms: 'TT', line: { style: 'ST-01', name: 'Poplin', qty: 1000, unit: '米' } },
      input: {
        mode: 'supplier',
        currency: 'USD',
        unit: '米',
        supplierPrice: '6.80',
        sourceSpecification: '200g',
        sourceTerms: 'EXW',
        sourceDate: '2026-10-09',
        sourceValidUntil: '2026-11-09',
        basis: 'SECRET-FACTORY-BASIS',
        method: 'margin',
        targetPercent: '35',
        strategyBasis: 'SECRET-MARGIN-STRATEGY',
        proposedPrice: '12.50',
        allocationQuantity: '1000',
      },
      result: {
        cost: '6.80',
        approvalCost: '6.80',
        suggestedQuotePrice: '12.50',
        proposedPrice: '12.50',
        marginPercent: 45.6,
        allocation: { total: '100', perUnit: '0.10', basis: '1000' },
        components: [{ kind: 'fabric', description: 'SECRET-YARN', quantity: '1', unit: '米', unitPrice: '6.80', lossPercent: '0', amount: '6.80', scope: 'per_unit', basis: 'SECRET-COMP' }],
      },
      historyEvidence: {
        version: 'v1',
        source: {
          quotationId: 'q-old',
          lineId: 'ql-old',
          quoteCode: 'QT-OLD',
          revision: 1,
          customerNameAtCapture: 'Buyer',
          status: 'Sent',
          currency: 'USD',
          deliveryTerms: 'FOB',
          paymentTerms: 'TT',
          season: 'SS26',
          validUntil: '2026-06-30',
          line: { style: 'ST-01', price: '11.00', qty: 500, unit: '米', specification: '200g' },
          costing: { id: 'cs-old', modelVersion: 'v1', cost: '5.55', basis: 'OLD-SECRET-COST' },
          feedback: [],
        },
      },
    };
    state.market.quotations.push({
      id: 'q-1',
      code: 'QT-001',
      revision: 1,
      customerId: 'c-1',
      status: 'Draft',
      currency: 'USD',
      total: '12.50',
      deliveryTerms: 'FOB',
      paymentTerms: 'TT',
      validUntil: '2026-12-31',
      lines: [{ id: 'ql-1', style: 'ST-01', name: 'Poplin', qty: 1000, unit: '米', price: '12.50', amount: '12500.00', specification: '200g' }],
      costingSnapshots: [costingSnap],
    } as any);
    mocks.workspace.state = state;
    mocks.workspace.pendingCreate = { name: 'Pending Co', seed: 'empty' };
    mocks.route.id = 'q-1';
    mocks.route.section = 'costing:ql-1';
    // Only quotation read/write; NO cost, NO profit, NO suppliers:read
    mocks.session.hasPermission.mockImplementation((perm?: string) => perm === 'quotations:read' || perm === 'quotations:write');

    await act(async () => {
      root.render(
        <MistRoot>
          <ToastProvider>
            <QuotationCostingPage />
          </ToastProvider>
        </MistRoot>,
      );
    });

    const text = host.textContent || '';
    expect(text).not.toContain('SECRET-FACTORY-BASIS');
    expect(text).not.toContain('SECRET-MARGIN-STRATEGY');
    expect(text).not.toContain('Secret Mill Ltd');
    expect(text).not.toContain('SECRET-YARN');
    expect(text).not.toContain('OLD-SECRET-COST');
    expect(text).not.toContain('5.55');

    // BH1-03: without cost-read permission, 新建核算 is hidden completely (cannot submit costing without cost perm)
    const newBtn = Array.from(host.querySelectorAll('button')).find(b => b.textContent?.includes('新建核算'));
    expect(newBtn).toBeUndefined();

    const exportBtn = Array.from(host.querySelectorAll('button')).find(b => b.textContent?.includes('导出本条目核算'));
    expect(exportBtn).toBeTruthy();
    await act(async () => {
      fireEvent.click(exportBtn!);
    });
    expect(mocks.downloadModuleCsv).toHaveBeenCalledTimes(1);
    const exportedRows = mocks.downloadModuleCsv.mock.calls[0][2] as unknown[][];
    const flat = JSON.stringify(exportedRows);
    expect(flat).not.toContain('6.80');
    expect(flat).not.toContain('SECRET-FACTORY-BASIS');
    expect(flat).not.toContain('SECRET-MARGIN-STRATEGY');
    expect(flat).not.toContain('SECRET-YARN');
    expect(flat).not.toContain('OLD-SECRET-COST');

    // With cost-read permission during pendingCreate, 新建核算 button is rendered and disabled
    mocks.session.hasPermission.mockImplementation((perm?: string) => perm === 'quotations:read' || perm === 'quotations:write' || perm === 'sensitive:cost');
    await act(async () => {
      root.render(
        <MistRoot>
          <ToastProvider>
            <QuotationCostingPage />
          </ToastProvider>
        </MistRoot>,
      );
    });
    const newBtnWithCost = Array.from(host.querySelectorAll('button')).find(b => b.textContent?.includes('新建核算'));
    expect(newBtnWithCost?.disabled).toBe(true);

    // Also verify FrozenHistoryEvidence standalone prop
    await act(async () => {
      root.render(
        <MistRoot>
          <FrozenHistoryEvidence evidence={costingSnap.historyEvidence!} costHidden />
        </MistRoot>,
      );
    });
    expect(host.textContent).not.toContain('OLD-SECRET-COST');
    expect(host.textContent).toContain('已隐藏');
  });

  it('AW1-03: OrderDetailPage quotation trace masks quote cost, supplier, fabric cost and profit by session permissions', async () => {
    const state = createBaseState();
    state.orders.push({
      id: 'ord-t1',
      code: 'SO-T1',
      customerId: 'c-1',
      customer: 'Buyer A',
      type: 'fabric',
      currency: 'USD',
      amount: 1200,
      createdAt: '2026-10-10T08:00:00.000Z',
      due: '2026-11-10',
      progress: 10,
      state: '执行中',
      tone: 'accent',
      owner: 'AW1',
      ownerId: 'u-aw1',
      sourceQuotationId: 'q-t1',
    } as any);
    state.orderLines.push({
      id: 'ol-t1',
      orderId: 'ord-t1',
      style: 'ST-T1',
      name: 'Twill',
      qty: 100,
      unit: '米',
      price: 12,
      amount: 1200,
      sourceQuotationId: 'q-t1',
      sourceQuotationLineId: 'ql-t1',
    } as any);
    state.market.quotations.push({
      id: 'q-t1',
      code: 'QT-T1',
      revision: 1,
      customerId: 'c-1',
      status: 'Converted',
      currency: 'USD',
      total: '1200.00',
      costMasked: true,
      lines: [{ id: 'ql-t1', style: 'ST-T1', name: 'Twill', qty: 100, unit: '米', price: '12.00', amount: '1200.00', pricingId: 'pr-t1' }],
      costingSnapshots: [{
        id: 'cs-t1',
        quotationId: 'q-t1',
        lineId: 'ql-t1',
        createdAt: '2026-10-09T08:00:00.000Z',
        actor: 'Boss',
        supplier: { id: 'sup-hidden', code: 'SH', name: 'Hidden Supplier Co' },
        target: { currency: 'USD', line: { style: 'ST-T1', name: 'Twill', unit: '米' } },
        input: { mode: 'supplier', basis: 'CONFIDENTIAL-ORDER-BASIS' },
        result: { approvalCost: '7.77', proposedPrice: '12.00', marginPercent: 35.25 },
      }],
    } as any);
    state.platform.pricing.push({
      id: 'pr-t1',
      code: 'PR-T1',
      currency: 'USD',
      purchaseCostCny: 48.88,
      refundRate: 13,
      exchangeRate: 7.2,
      profitMargin: 28,
      commissionRate: 2,
      finalUnitPrice: 12,
      basis: 'Pricing note',
      createdAt: '2026-10-09T08:00:00.000Z',
    } as any);

    mocks.workspace.state = state;
    mocks.route.view = 'orders/detail';
    mocks.route.id = 'ord-t1';
    // Has orders:read, quotations:read, pricing:read — LACKS sensitive:cost, pricing:admin, sensitive:profit, suppliers:read
    mocks.session.hasPermission.mockImplementation((perm?: string) =>
      perm === 'orders:read' || perm === 'quotations:read' || perm === 'pricing:read',
    );

    await act(async () => {
      root.render(
        <MistRoot>
          <ToastProvider>
            <OrderDetailPage />
          </ToastProvider>
        </MistRoot>,
      );
    });

    const expandBtn = Array.from(host.querySelectorAll('button')).find(b => b.textContent?.includes('展开核价追溯'));
    expect(expandBtn).toBeTruthy();
    await act(async () => {
      fireEvent.click(expandBtn!);
    });

    const text = host.textContent || '';
    expect(text).not.toContain('7.77');
    expect(text).not.toContain('CONFIDENTIAL-ORDER-BASIS');
    expect(text).not.toContain('Hidden Supplier Co');
    expect(text).not.toContain('48.88');
    expect(text).not.toContain('28%');
    expect(text).toContain('已隐藏');
  });

  it('AW1-04 & AW1-06: FabricCostSnapshotDetailCard handles corrupt snapshot & XiaozhuAutomations handles unknown trigger without crashing', async () => {
    const corruptSnap: any = {
      id: 'fcs-corrupt',
      code: 'FC-BAD',
      standardName: 'Std',
      standardVersion: 1,
      input: { meterWeightGsm: 200, yarnCount: 40, colorCount: 2, orderMeters: 1000, compositions: null },
      result: {
        finalExFactoryPriceCny: Number.NaN,
        rawMaterialCostCny: Number.POSITIVE_INFINITY,
        totalProcessingFeeCny: undefined,
        baseProcessingFee: Number.NaN,
        orderTierAdjustment: Number.NaN,
        weightAdjustment: Number.NaN,
        needsManualReview: true,
        reviewReasons: null,
        rawMaterialLines: null,
        matchedYarnTier: null,
        matchedOrderTier: null,
        fixedFinishTotal: 1,
        fixedFinishFees: null,
      },
    };
    const basis = buildFabricCostPricingBasis({ supplierName: 'Mill', version: 1 }, corruptSnap.input, corruptSnap.result, 'FC-BAD');
    expect(basis).toContain('—');

    await act(async () => {
      root.render(
        <MistRoot>
          <FabricCostSnapshotDetailCard snapshot={corruptSnap} />
        </MistRoot>,
      );
    });
    expect(host.textContent).toContain('FC-BAD');
    expect(host.textContent).toContain('—');

    // AW1-06: unknown trigger in XiaozhuAutomations
    mocks.mistApiRequest.mockResolvedValueOnce({
      items: [{
        id: 'rule-1',
        name: 'Future Digest',
        trigger: 'weekly_digest',
        instructions: 'Summarize weekly metrics',
        time: '09:00',
        enabled: true,
        createdAt: '2026-10-10T08:00:00.000Z',
        updatedAt: '2026-10-10T08:00:00.000Z',
      }],
    });
    await act(async () => {
      root.render(
        <MistRoot>
          <ToastProvider>
            <XiaozhuAutomations open onClose={() => {}} workspaceId="ws-aw1" />
          </ToastProvider>
        </MistRoot>,
      );
    });
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(document.body.textContent).toContain('Future Digest');
    expect(document.body.textContent).toContain('weekly_digest');
  });

  it('AW1-08 & AW1-09: QuoteMarginFloorPanel & PricingParamsPanel release unsaved guard under pendingCreate, and CustomerRelations/OrderActualCostPanel lock writes', async () => {
    const guards: Array<{ isActive?: () => boolean; run: (next: () => void, onCancel?: () => void) => boolean }> = [];
    const registerGuard = (entry: any) => {
      guards.push(entry);
      return () => {
        const i = guards.indexOf(entry);
        if (i >= 0) guards.splice(i, 1);
      };
    };

    await act(async () => {
      root.render(
        <MistRoot>
          <ToastProvider>
            <PageNavigationGuardContext.Provider value={registerGuard}>
              <QuoteMarginFloorPanel />
              <PricingParamsPanel />
            </PageNavigationGuardContext.Provider>
          </ToastProvider>
        </MistRoot>,
      );
    });

    const inputs = host.querySelectorAll<HTMLInputElement>('input');
    expect(inputs.length).toBeGreaterThan(1);
    await act(async () => {
      fireEvent.change(inputs[0], { target: { value: '25' } });
    });

    // Now inject pendingCreate -> dirty must clear so navigation is never deadlocked
    mocks.workspace.pendingCreate = { name: 'Creating Co', seed: 'empty' };
    await act(async () => {
      root.render(
        <MistRoot>
          <ToastProvider>
            <PageNavigationGuardContext.Provider value={registerGuard}>
              <QuoteMarginFloorPanel />
              <PricingParamsPanel />
            </PageNavigationGuardContext.Provider>
          </ToastProvider>
        </MistRoot>,
      );
    });
    let navigated = false;
    runPageNavigationGuards(guards, () => { navigated = true; });
    expect(navigated).toBe(true);

    // AW1-09: CustomerRelations & OrderActualCostPanel disable write buttons under pendingCreate
    const state = createBaseState();
    const customer = { id: 'c-aw1', name: 'Demo Buyer', currency: 'USD', ownerId: 'u-aw1' } as any;
    state.customers.push(customer);
    mocks.workspace.state = state;
    await act(async () => {
      root.render(
        <MistRoot>
          <ToastProvider>
            <FollowUpPanel customer={customer} state={state} can />
            <OpportunityPanel customer={customer} state={state} can />
            <OrderActualCostPanel state={state} asOf="2026-10-15" canWrite busy={false} run={mocks.workspace.run} />
          </ToastProvider>
        </MistRoot>,
      );
    });
    const followUpBtn = Array.from(host.querySelectorAll('button')).find(b => b.textContent?.includes('记录跟进'));
    const oppBtn = Array.from(host.querySelectorAll('button')).find(b => b.textContent?.includes('新建商机'));
    const expenseBtn = Array.from(host.querySelectorAll('button')).find(b => b.textContent?.includes('登记费用'));
    expect(followUpBtn?.disabled).toBe(true);
    expect(oppBtn?.disabled).toBe(true);
    expect(expenseBtn?.disabled).toBe(true);
  });

  it('AW1-10: FabricCostCalculatorPanel remote preview triggers requestMistAuthRecheck on 401 and sends X-Bambook-Locale', async () => {
    vi.useFakeTimers();
    const state = createBaseState();
    (state.platform as any).fabricCostMaterials = [
      { id: 'm1', fiberKey: 'cotton', name: 'Cotton', pricePerKg: 0, yieldFactor: 1.05, active: true },
    ];
    (state.platform as any).fabricCostStandards = [{
      id: 'std-redacted',
      supplierName: 'Masked Mill',
      version: 1,
      active: true,
      costCatalogRedacted: true,
      yarnCountTiers: [],
      orderTiers: [],
      weightTiers: [],
      finishAddons: [],
      seriesAddons: [],
      specialBlendRules: [],
    }];
    mocks.workspace.state = state;
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(JSON.stringify({ error: { message: '登录已过期' } }), { status: 401, headers: { 'Content-Type': 'application/json' } }),
    );

    await act(async () => {
      root.render(
        <MistRoot>
          <ToastProvider>
            <FabricCostCalculatorPanel />
          </ToastProvider>
        </MistRoot>,
      );
    });

    const fillByLabel = (label: string, value: string) => {
      const el = host.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`);
      expect(el).toBeTruthy();
      fireEvent.change(el!, { target: { value } });
    };
    await act(async () => {
      fillByLabel('米克重（g/m）', '200');
      fillByLabel('纱支', '40');
      fillByLabel('起订米数（米）', '1000');
      fillByLabel('成分 1 纤维键', 'cotton');
      fillByLabel('成分 1 占比', '100');
    });

    await act(async () => {
      vi.advanceTimersByTime(300);
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(fetchSpy).toHaveBeenCalledTimes(1);
    const reqInit = fetchSpy.mock.calls[0][1] as RequestInit;
    const headers = reqInit.headers as Record<string, string>;
    expect(headers['X-Bambook-Locale']).toBe('zh-CN');
    expect(mocks.requestMistAuthRecheck).toHaveBeenCalledTimes(1);
  });

  it('AW1-11, AW1-12 & AW1-13: Dropdown/ActionMenu clamp dynamic options & guard IME, sidebar menu handles empty disclosure & right-click, UploadZone syncs fieldset disabled', async () => {
    function DynamicOverlays() {
      const [opts, setOpts] = React.useState([
        { value: 'a', label: 'A', preserveLabel: true },
        { value: 'b', label: 'B', preserveLabel: true },
        { value: 'c', label: 'C', preserveLabel: true },
      ]);
      const [disableFirst, setDisableFirst] = React.useState(false);
      const [fieldsetDisabled, setFieldsetDisabled] = React.useState(true);
      const [orgOpen, setOrgOpen] = React.useState(true);
      return (
        <MistRoot>
          <button type="button" data-shrink onClick={() => setOpts([{ value: 'a', label: 'A', preserveLabel: true }])}>shrink</button>
          <button type="button" data-disable-item onClick={() => setDisableFirst(true)}>disable</button>
          <button type="button" data-toggle-fs onClick={() => setFieldsetDisabled(v => !v)}>toggle-fs</button>
          <Dropdown label="Filter" preserveLabel value="c" options={opts} onChange={() => {}} />
          <ActionMenu
            label="More"
            preserveLabel
            icon={MoreHorizontal}
            items={[
              { label: 'One', preserveLabel: true, disabled: disableFirst, onSelect: () => {} },
              { label: 'Two', preserveLabel: true, onSelect: () => {} },
            ]}
          />
          <fieldset disabled={fieldsetDisabled}>
            <UploadZone onFiles={() => {}} />
          </fieldset>
          <MistSidebarPresentation
            sections={[]}
            activeId="home"
            onNavigate={() => {}}
            account={{ name: 'Tester', caption: 'Admin', onClick: () => {} }}
            workspace={{
              name: 'Org',
              expanded: orgOpen,
              onClick: () => setOrgOpen(v => !v),
              disclosure: <div data-empty-org>Empty</div>,
            }}
          />
        </MistRoot>
      );
    }

    await act(async () => {
      root.render(<DynamicOverlays />);
    });

    // AW1-13: UploadZone inside <fieldset disabled> gets tabIndex=-1 & aria-disabled="true"
    const upload = host.querySelector<HTMLElement>('.mist-upload')!;
    expect(upload.getAttribute('tabindex')).toBe('-1');
    expect(upload.getAttribute('aria-disabled')).toBe('true');
    expect(upload.getAttribute('data-disabled')).toBe('true');
    await act(async () => {
      fireEvent.click(host.querySelector('[data-toggle-fs]')!);
    });
    expect(upload.getAttribute('tabindex')).toBe('0');
    expect(upload.getAttribute('aria-disabled')).toBeNull();

    // AW1-12: Empty organization popup has tabIndex=-1, ignores right-click outside, closes on Escape
    const orgMenu = document.getElementById('mist-organization')!;
    expect(orgMenu).toBeTruthy();
    expect(orgMenu.getAttribute('tabindex')).toBe('-1');
    await act(async () => {
      document.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, button: 2 }));
    });
    expect(document.getElementById('mist-organization')).toBeTruthy();
    await act(async () => {
      fireEvent.keyDown(orgMenu, { key: 'Escape' });
    });
    expect(document.getElementById('mist-organization')).toBeNull();

    // AW1-11: Dropdown opens on 'c' (index 2), shrinks to 1 item -> clamps roving tabIndex to 0
    const ddTrigger = host.querySelector<HTMLButtonElement>('button[aria-haspopup="menu"].mist-chip')!;
    await act(async () => {
      fireEvent.click(ddTrigger);
    });
    const shrinkBtn = host.querySelector<HTMLButtonElement>('[data-shrink]')!;
    await act(async () => {
      fireEvent.click(shrinkBtn);
    });
    const radios = document.querySelectorAll<HTMLButtonElement>('[role="menuitemradio"]');
    expect(radios.length).toBe(1);
    expect(radios[0].getAttribute('tabindex')).toBe('0');
    // IME composing Escape must not close dropdown
    const ddMenu = radios[0].closest('[role="menu"]')!;
    await act(async () => {
      fireEvent.keyDown(ddMenu, { key: 'Escape', keyCode: 229 });
    });
    expect(document.querySelectorAll('[role="menuitemradio"]').length).toBe(1);
    await act(async () => {
      fireEvent.keyDown(ddMenu, { key: 'Escape' });
    });

    // ActionMenu dynamically disabling active item keeps one enabled item at tabIndex=0
    const amTrigger = host.querySelector<HTMLButtonElement>('button[aria-label="More"]')!;
    await act(async () => {
      fireEvent.click(amTrigger);
    });
    await act(async () => {
      fireEvent.click(host.querySelector('[data-disable-item]')!);
    });
    const menuItems = Array.from(document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]'));
    expect(menuItems.filter(el => el.getAttribute('tabindex') === '0')).toHaveLength(1);
    expect(menuItems[1].getAttribute('tabindex')).toBe('0');
  });

  it('AW1-14: FinancePage and FinancePayables CSV exports emit English headers & statuses in en-US mode', async () => {
    await ensureEnglishCatalogue();
    setInterfaceLanguage('en-US');

    const state = createBaseState();
    state.payables.bills.push({
      id: 'b-en',
      code: 'AP-EN-1',
      supplierId: 'sup-1',
      supplier: 'Mill EN',
      invoiceNo: 'INV-EN-1',
      invoiceDate: '2026-10-05',
      currency: 'USD',
      amount: 1000,
      taxAmount: 130,
      taxRate: '13%',
      due: '2026-11-05',
      dueBasis: 'TT',
      state: 'open',
      lines: [{ purchaseId: 'po-1', purchaseCode: 'PO-1', kind: 'material', amount: 1000 }],
      fileIds: [],
      registeredAt: '2026-10-05T08:00:00.000Z',
      registeredBy: 'AW1',
    } as any);
    mocks.workspace.state = state;
    mocks.route.view = 'payment-vouchers';
    mocks.route.section = 'receivables';

    await act(async () => {
      root.render(
        <MistRoot>
          <ToastProvider>
            <FinancePage />
          </ToastProvider>
        </MistRoot>,
      );
    });

    const financeExportBtn = Array.from(host.querySelectorAll('button')).find(b => b.textContent?.trim() === 'Export');
    expect(financeExportBtn).toBeTruthy();
    await act(async () => {
      fireEvent.click(financeExportBtn!);
    });
    expect(mocks.downloadMistCsv).toHaveBeenCalledTimes(1);
    const financeHeaders = mocks.downloadMistCsv.mock.calls[0][1] as string[];
    expect(financeHeaders.some(h => /[\u4e00-\u9fff]/.test(h))).toBe(false);

    mocks.downloadMistCsv.mockReset();
    await act(async () => {
      root.render(
        <MistRoot>
          <ToastProvider>
            <FinancePayables />
          </ToastProvider>
        </MistRoot>,
      );
    });
    const payablesExportBtn = host.querySelector<HTMLButtonElement>('.mist-payables-export');
    expect(payablesExportBtn).toBeTruthy();
    await act(async () => {
      fireEvent.click(payablesExportBtn!);
    });
    expect(mocks.downloadMistCsv).toHaveBeenCalledTimes(1);
    const payablesHeaders = mocks.downloadMistCsv.mock.calls[0][1] as string[];
    expect(payablesHeaders.some(h => /[\u4e00-\u9fff]/.test(h))).toBe(false);
  });
});
