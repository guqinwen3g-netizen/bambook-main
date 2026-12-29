// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getByRole, queryByRole } from '@testing-library/dom';
import { View } from '../../../../types';
import { MistRoot, ToastProvider } from '../../../../components/mist';
import { applyMistCommand, createMistState, type MistCommand, type MistContext, type MistState } from '../../../../server/src/shared/mistWorkspace';
import { orderActualCost } from '../../../../server/src/shared/mistOrderCost';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

const mocks = vi.hoisted(() => ({
  perms: new Set<string>(['*']),
  roles: new Set<string>(),
  views: new Set<string>(),
  localMode: false,
  user: { id: 'u-1', displayName: '测试员', email: 'u1@demo.local', companyId: 'co-1', businessAttributes: [] as string[] } as any,
  state: null as MistState | null,
  workspace: { id: 'ws-1', name: '演示公司', revision: 5, ownerId: 'owner-1', access: { role: 'member', canManageCompany: true, canManageMembers: false, companyLibrary: true, hidden: [] as any[] } } as any,
  route: { view: 'pricing', section: undefined as string | undefined, id: undefined as string | undefined, customerId: undefined as string | undefined } as any,
  go: vi.fn(),
  run: vi.fn(async () => ({ revision: 6, result: { id: 'new-1' } })),
  downloadedCsv: [] as Array<{ filename: string; headers: string[]; rows: unknown[][] }>,
}));

vi.mock('../runtime/auth', async () => {
  const actual = await vi.importActual<typeof import('../runtime/auth')>('../runtime/auth');
  const session = () => ({
    status: 'authenticated' as const,
    sessionKey: 'bg1-session',
    localMode: mocks.localMode,
    user: mocks.user,
    hasPermission: (...scopes: string[]) => mocks.perms.has('*') || scopes.some(s => mocks.perms.has(s)),
    hasRole: (...rs: string[]) => rs.some(r => mocks.roles.has(r)),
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
    mistApiRequest: vi.fn(async () => ({})),
  };
});

vi.mock('../nav', () => ({
  useNav: () => ({ route: mocks.route, go: mocks.go }),
}));

vi.mock('./modules/ModuleWorkbench', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./modules/ModuleWorkbench')>();
  return {
    ...actual,
    downloadModuleCsv: (filename: string, headers: string[], rows: unknown[][]) => {
      mocks.downloadedCsv.push({ filename, headers, rows });
    },
  };
});

import { OrderActualCostPanel } from './modules/OrderActualCostPanel';
import { CostPage } from './modules/CostPage';
import { PricingPage } from './modules/PricingPage';
import { OpportunityPanel } from './CustomerRelations';
import { voidBlocker } from './modules/DocumentCenterPage';
import { FinancePayables } from './FinancePayables';
import { ClaimsPage } from './modules/ClaimsPage';
import { OrderTerminationButton } from './OrderTermination';
import { HomePage } from './HomePage';
import { organizationApi, OrganizationRequestError } from '../runtime/organization';

function makeDemoState(): MistState {
  let seq = 0;
  const ctx: MistContext = { id: () => `bg1-${++seq}`, now: '2026-10-18T02:00:00Z', actorName: '财务', actorId: 'u-1' };
  const s = createMistState(ctx, 'demo');
  (s as any).fxPeriodRates = [
    { id: 'fx-usd', currency: 'USD', month: '2026-10', rate: '7.100000' },
    { id: 'fx-eur', currency: 'EUR', month: '2026-10', rate: '7.800000' },
  ];
  return s;
}

function setInputValue(el: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement, val: string) {
  const proto = Object.getPrototypeOf(el);
  const desc = Object.getOwnPropertyDescriptor(proto, 'value');
  desc?.set?.call(el, val);
  el.dispatchEvent(new Event('input', { bubbles: true }));
  el.dispatchEvent(new Event('change', { bubbles: true }));
}

describe('Wave BG1: profit masking P0, masked pricing deviation, CRM links, body timeouts, permission gates & businessAttributes', () => {
  let host: HTMLDivElement;
  let root: ReturnType<typeof createRoot>;

  beforeEach(() => {
    mocks.perms = new Set(['*']);
    mocks.roles = new Set();
    mocks.views = new Set();
    mocks.localMode = false;
    mocks.user = { id: 'u-1', displayName: '测试员', email: 'u1@demo.local', companyId: 'co-1', businessAttributes: [] };
    mocks.state = makeDemoState();
    mocks.route = { view: 'pricing', section: undefined, id: undefined, customerId: undefined };
    mocks.go.mockReset();
    mocks.run.mockReset();
    mocks.run.mockResolvedValue({ revision: 6, result: { id: 'new-1' } });
    mocks.downloadedCsv = [];
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
  });

  afterEach(() => {
    act(() => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it('BG1-01 (P0): OrderActualCostPanel & CostPage hide actual margin & margin rate for external orders when sensitive:profit is absent, including drawer and CSV export', async () => {
    mocks.perms = new Set(['reports:admin', 'reports:read', 'orders:read', 'procurement:read', 'invoices:read', 'sensitive:cost', 'sensitive:tax_base']);
    const state = mocks.state!;
    const targetOrder = state.orders.find(o => (!o.governance || o.governance.status === 'approved') && o.governance?.contract?.kind !== 'internal' && orderActualCost(state, o.id, 'period', '2026-10', '2026-10-18').status === 'ok')!;
    expect(targetOrder).toBeTruthy();
    const actual = orderActualCost(state, targetOrder.id, 'period', '2026-10', '2026-10-18');
    expect(actual.status).toBe('ok');
    expect(actual.marginIn).not.toBeNull();
    const leakNumber = Math.abs(actual.marginIn!).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

    act(() => {
      root.render(
        <MistRoot><ToastProvider>
          <OrderActualCostPanel state={state} asOf="2026-10-18" canWrite={false} busy={false} run={mocks.run} />
        </ToastProvider></MistRoot>,
      );
    });

    // External order table & StatCard must NOT display plaintext marginIn or marginEx when !sensitive:profit
    expect(host.textContent).not.toContain(leakNumber);
    expect(host.textContent).toContain('已隐藏');

    // Open detail drawer and verify margin/rate facts are masked
    const table = getByRole(host, 'table', { name: '订单实际核算' });
    const row = [...table.querySelectorAll('[role="row"]')].find(r => r.textContent?.includes(targetOrder.code))!;
    await act(async () => { (row as HTMLElement).click(); });
    const detail = document.querySelector(`[data-order-cost-detail="${targetOrder.id}"]`) as HTMLElement;
    expect(detail).toBeTruthy();
    expect(detail.textContent).not.toContain(leakNumber);

    // Export CSV and verify margin columns are '已隐藏' while purchase cost remains visible
    await act(async () => { getByRole(host, 'button', { name: '导出 CSV' }).click(); });
    expect(mocks.downloadedCsv.length).toBe(1);
    const exportedRow = mocks.downloadedCsv[0].rows.find(r => r[0] === targetOrder.code)!;
    expect(exportedRow[7]).toBe('已隐藏'); // 毛利不含退税
    expect(exportedRow[8]).toBe('已隐藏'); // 毛利含退税
    expect(exportedRow[9]).toBe('已隐藏'); // 毛利率%

    // CostPage orders & period tabs also mask margin when !sensitive:profit
    mocks.route = { view: 'bom', section: 'period', id: undefined, customerId: undefined };
    act(() => {
      root.render(<MistRoot><ToastProvider><CostPage reference={<div />} /></ToastProvider></MistRoot>);
    });
    expect(host.textContent).not.toContain(leakNumber);
    expect(host.textContent).toContain('已隐藏');
  });

  it('BG1-02 & BG1-06 (P1): PricingPage exposes deviationReason when standard.profitMasked is true, submits it, and gates PricingApplyCard on quotations:write', async () => {
    mocks.perms = new Set(['pricing:read', 'pricing:write', 'orders:read']);
    mocks.route = { view: 'pricing', section: 'calculator', id: undefined, customerId: undefined };
    const state = mocks.state!;
    const order = state.orders[0];
    state.platform.pricingParams = [{
      id: 'pp-masked',
      family: order.type,
      version: 1,
      profitMargin: undefined as any,
      profitMasked: true,
      commissionRate: 2,
      effectiveFrom: '2026-01-01',
      reason: '',
      createdAt: '2026-01-01T00:00:00Z',
      createdBy: '老板',
      createdById: 'boss-1',
    }];

    act(() => {
      root.render(<MistRoot><ToastProvider><PricingPage /></ToastProvider></MistRoot>);
    });

    const sourceSelect = host.querySelector('select[name="pricing.source"]') as HTMLSelectElement;
    act(() => { setInputValue(sourceSelect, 'o:' + order.id); });

    const devReasonEl = host.querySelector('textarea[name="pricing.deviationReason"]') as HTMLTextAreaElement;
    expect(devReasonEl).toBeTruthy();

    act(() => {
      setInputValue(host.querySelector('input[name="pricing.purchaseCostCny"]') as HTMLInputElement, '100');
      setInputValue(host.querySelector('input[name="pricing.refundRate"]') as HTMLInputElement, '13');
      setInputValue(host.querySelector('input[name="pricing.exchangeRate"]') as HTMLInputElement, '7.1');
      setInputValue(host.querySelector('input[name="pricing.profitMargin"]') as HTMLInputElement, '5');
      setInputValue(host.querySelector('input[name="pricing.commissionRate"]') as HTMLInputElement, '2');
      setInputValue(devReasonEl, '客户大单特批折扣');
      setInputValue(host.querySelector('textarea[name="pricing.basis"]') as HTMLTextAreaElement, '2026-10 试算口径');
    });

    await act(async () => {
      getByRole(host, 'button', { name: '保存定价记录' }).click();
    });

    expect(mocks.run).toHaveBeenCalledTimes(1);
    const cmd = (mocks.run.mock.calls[0] as any)[0];
    expect(cmd.type).toBe('platform.pricing.save');
    expect(cmd.payload.deviationReason).toBe('客户大单特批折扣');

    // BG1-06: PricingApplyCard should NOT allow writing back to quotation without quotations:write
    const applyBtn = queryByRole(host, 'button', { name: /写入报价/ });
    if (applyBtn) {
      expect((applyBtn as HTMLButtonElement).disabled).toBe(true);
    }
  });

  it('BG1-03 (P1): OpportunityPanel omits orderIds/quotationIds/devIds when editing an opportunity without those module read permissions', async () => {
    mocks.perms = new Set(['relations:read', 'relations:write']);
    const state = mocks.state!;
    const customer = state.customers[0];
    const oppId = 'opp-bg1-1';
    state.crm.opportunities.push({
      id: oppId,
      customerId: customer.id,
      title: '原商机标题',
      domain: 'garment',
      stage: 'quoting',
      amount: '50000',
      currency: 'USD',
      expectedDate: '2026-12-01',
      owner: '测试员',
      ownerId: 'u-1',
      note: '原备注',
      lossReason: '',
      devIds: ['hidden-dev-1'],
      quotationIds: ['hidden-q-1'],
      orderIds: ['hidden-o-1'],
      history: [{ at: '2026-10-01T00:00:00Z', actor: '测试员', from: null, to: 'intent', note: '建' }],
      createdAt: '2026-10-01T00:00:00Z',
      updatedAt: '2026-10-01T00:00:00Z',
    });

    act(() => {
      root.render(
        <MistRoot><ToastProvider>
          <OpportunityPanel customer={customer} state={state} can={true} canChangeOwner={false} />
        </ToastProvider></MistRoot>,
      );
    });

    const row = [...host.querySelectorAll('[role="row"]')].find(r => r.textContent?.includes('原商机标题'))!;
    await act(async () => { (row as HTMLElement).click(); });
    await act(async () => { getByRole(document.body, 'button', { name: '编辑 / 关联' }).click(); });

    const dialog = getByRole(document.body, 'dialog', { name: '编辑商机' });
    const titleInput = dialog.querySelector('input') as HTMLInputElement;
    act(() => { setInputValue(titleInput, '更新后商机标题'); });
    await act(async () => { getByRole(dialog, 'button', { name: '保存商机' }).click(); });

    expect(mocks.run).toHaveBeenCalledTimes(1);
    const cmd = (mocks.run.mock.calls[0] as any)[0];
    expect(cmd.type).toBe('crm.opportunity.save');
    expect(cmd.payload.id).toBe(oppId);
    expect(cmd.payload.input.orderIds).toBeUndefined();
    expect(cmd.payload.input.quotationIds).toBeUndefined();
    expect(cmd.payload.input.devIds).toBeUndefined();
  });

  it('BG1-04 (P1): organizationApi.call & exportAuditLogs enforce timeout during body reading and reject 200 non-JSON responses', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => { throw new SyntaxError('Unexpected token <'); },
    })));
    await expect(organizationApi.listAccounts()).rejects.toThrow(OrganizationRequestError);
    await expect(organizationApi.listAccounts()).rejects.toMatchObject({ code: 'INVALID_RESPONSE' });

    // Body stall timeout during response.blob()
    vi.useFakeTimers();
    vi.stubGlobal('fetch', vi.fn(async () => ({
      ok: true,
      status: 200,
      blob: () => new Promise<Blob>(() => {}),
    })));
    const exportPromise = organizationApi.exportAuditLogs({});
    const caught = exportPromise.catch(e => e);
    await vi.advanceTimersByTimeAsync(31_000);
    const err = await caught;
    expect(err).toBeInstanceOf(Error);
    expect(err.message).toContain('超时');
  });

  it('BG1-05 (P1): voidBlocker blocks voiding a finance-recognized CI when caller lacks invoices:write', () => {
    const state = mocks.state!;
    const shp = state.fulfillment.shipments[0];
    shp.state = 'preparing';
    const order = state.orders.find(o => o.id === shp.lines[0].orderId)!;
    const invId = 'inv-bg1-recognized';
    state.invoices.push({
      id: invId,
      code: 'INV-BG1-01',
      orderId: order.id,
      customer: order.customer,
      currency: order.currency,
      amount: 1000,
      open: 1000,
      due: '2026-11-30',
      issuedAt: '2026-10-18',
      financeStatus: 'recognized',
    } as any);
    const doc = {
      id: 'doc-bg1-ci',
      shipmentId: shp.id,
      orderId: order.id,
      type: 'CI' as const,
      number: 'CI-BG1-01',
      version: 1,
      title: '商业发票',
      dueDate: '2026-11-30',
      content: 'CI',
      fileIds: [],
      status: 'issued' as const,
      invoiceId: invId,
      createdAt: '2026-10-18T00:00:00Z',
      actor: '单证',
    };
    expect(voidBlocker(state, doc as any, false)).toContain('财务开票权限');
    expect(voidBlocker(state, doc as any, true)).toBe('');
  });

  it('BG1-07 (P1): FinancePayables hides disposal review action when invoices:reconcile is present but invoices:read/vouchers:read/procurement:read is missing', () => {
    mocks.perms = new Set(['invoices:reconcile', 'invoices:read', 'vouchers:read']); // missing procurement:read
    mocks.route = { view: 'payables', section: undefined, id: undefined, customerId: undefined };
    const state = mocks.state!;
    const po = state.fulfillment.purchases.find(p => p.state === 'approved')!;
    mocks.workspace = {
      ...mocks.workspace,
      financialDisposals: [{
        returnId: 'mv-bg1-ret',
        purchaseId: po.id,
        purchaseCode: po.code,
        supplier: po.supplier,
        decision: 'scrap',
        disposalDecision: 'scrap',
        quantity: 5,
        unit: po.unit,
        referenceAmount: 500,
        currency: po.currency,
        report: 'QR-001',
        disposalEvidence: '报废依据',
        noRecovery: { evidence: '确认不追偿', at: '2026-10-18T00:00:00Z', actor: '主管' },
      }],
    };

    act(() => {
      root.render(<MistRoot><ToastProvider><FinancePayables /></ToastProvider></MistRoot>);
    });
    expect(host.textContent).toContain('退料财务核对');
    expect(queryByRole(host, 'button', { name: '核对' })).toBeNull();
  });

  it('BG1-08 (P2): ClaimsPage create form only lists finance-recognized invoices, excluding pending-finance invoices', async () => {
    mocks.perms = new Set(['aftersales:read', 'aftersales:write', 'orders:read', 'invoices:read']);
    mocks.route = { view: 'claims', section: undefined, id: undefined, customerId: undefined };
    const state = mocks.state!;
    const order = state.orders[0];
    state.invoices = [
      { id: 'inv-pending', code: 'INV-PENDING-01', orderId: order.id, customer: order.customer, currency: order.currency, amount: 500, open: 500, due: '2026-11-30', issuedAt: '2026-10-18', financeStatus: 'pending' } as any,
      { id: 'inv-rec', code: 'INV-RECOG-01', orderId: order.id, customer: order.customer, currency: order.currency, amount: 500, open: 500, due: '2026-11-30', issuedAt: '2026-10-18', financeStatus: 'recognized' } as any,
    ];

    act(() => {
      root.render(<MistRoot><ToastProvider><ClaimsPage /></ToastProvider></MistRoot>);
    });
    const createBtn = host.querySelector('[data-ai-guide="claims.create"]') as HTMLButtonElement
      || getByRole(host, 'button', { name: /登记客诉|新建/ });
    await act(async () => {
      createBtn.click();
    });
    const container = document.querySelector('[role="dialog"]') || host;
    const orderSelect = container.querySelector('select') as HTMLSelectElement;
    expect(orderSelect).toBeTruthy();
    act(() => { setInputValue(orderSelect, order.id); });
    expect(container.textContent).toContain('INV-RECOG-01');
    expect(container.textContent).not.toContain('INV-PENDING-01');
  });

  it('BG1-09 (P2): OrderTermination hides button on initial mount without orders:write, and HomePage matches fabric_business/garment_business enums', () => {
    // Part A: OrderTermination initial mount without orders:write
    mocks.perms = new Set(['orders:read']);
    const state = mocks.state!;
    const draftOrder = { ...state.orders[0], governance: { ...(state.orders[0].governance as any), status: 'draft' } };
    act(() => {
      root.render(
        <MistRoot><ToastProvider>
          <OrderTerminationButton state={state} order={draftOrder as any} busy={false} run={mocks.run} go={mocks.go} />
        </ToastProvider></MistRoot>,
      );
    });
    expect(queryByRole(host, 'button', { name: /作废|取消/ })).toBeNull();

    // Part B: HomePage matches server businessAttributes enum 'fabric_business'
    mocks.perms = new Set(['orders:read', 'orders:write', 'relations:read', 'quotations:read']);
    mocks.roles = new Set(['sales']);
    mocks.user = {
      id: 'u-fabric-sales',
      displayName: '面料业务员',
      email: 'fs@demo.local',
      companyId: 'co-1',
      roles: ['sales'],
      businessAttributes: ['fabric_business'],
    };
    mocks.route = { view: 'cockpit', section: undefined, id: undefined, customerId: undefined };
    act(() => {
      root.render(<MistRoot><ToastProvider><HomePage /></ToastProvider></MistRoot>);
    });
    expect(host.textContent).toContain('面料');
  });
});
