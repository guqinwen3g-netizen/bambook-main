// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getByRole, queryByRole } from '@testing-library/dom';
import { DevDetailPage } from './DevDetailPage';
import { CustomerPage } from './CustomerPage';
import { OrderDetailPage } from './OrderDetailPage';
import { MARKET_PAGES } from './modules/MarketPages';
import { Nav, type Route } from '../nav';
import { createMistState, type MistContext, type MistState } from '../../../../server/src/shared/mistWorkspace';
import { createMarketState } from '../../../../server/src/shared/mistMarket';
import { developmentDomain } from '../../../../server/src/shared/mistDevelopmentDomain';

const bridge = vi.hoisted(() => ({
  current: null as any,
  perms: new Set<string>(['products:write', 'quotations:read', 'quotations:write', 'quotations:convert', 'orders:read', 'orders:write', 'crm:read', 'crm:write', 'relations:read', 'relations:write', 'emails:write', 'emails:read', 'shipping:read', 'shipments:read', 'invoices:read', 'suppliers:read', 'suppliers:write']),
}));
vi.mock('../runtime/workspace', () => ({ useMistWorkspace: () => bridge.current, useOptionalMistWorkspace: () => bridge.current }));
vi.mock('../runtime/auth', () => {
  const useMistSession = () => ({
    sessionKey: 'track-d',
    user: { id: 'demo-sales', displayName: '顾言' },
    localMode: true,
    hasPermission: (scope: string) => bridge.perms.has(scope),
    hasRole: () => false,
    canAccessView: () => true,
  });
  return { useMistSession, useOptionalMistSession: useMistSession };
});

let host: HTMLDivElement, root: Root | undefined, state: MistState;
const go = vi.fn();

beforeEach(() => {
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  go.mockReset();
  bridge.perms = new Set(['products:write', 'quotations:read', 'quotations:write', 'quotations:convert', 'orders:read', 'orders:write', 'crm:read', 'crm:write', 'relations:read', 'relations:write', 'emails:write', 'emails:read', 'shipping:read', 'shipments:read', 'invoices:read', 'suppliers:read', 'suppliers:write']);
  let n = 0;
  const ctx: MistContext = { id: () => `td-${++n}`, now: '2026-10-16T08:00:00.000Z', actorName: '顾言', actorId: 'demo-sales' };
  state = createMistState(ctx, 'demo');
  state.market = createMarketState(ctx, state);
  bridge.current = {
    state,
    workspace: { id: 'w', ownerId: 'demo-sales', revision: 1, state },
    loading: false,
    saving: false,
    error: '',
    pending: null,
    pendingCreate: null,
    run: vi.fn(async () => ({ requestId: 'req-1', revision: 2, result: { id: 'saved-id', orderId: 'new-order-1' } })),
    uploadFile: vi.fn(async (file: File) => {
      const stored = { id: 'uploaded-po-1', name: file.name, mimeType: file.type || 'application/pdf', size: file.size || 10, storageKey: 'uploaded-po-1', createdAt: ctx.now };
      state.files.push(stored);
      return stored;
    }),
    downloadFile: vi.fn(),
    fileUrl: vi.fn(() => ''),
    refresh: vi.fn(),
    recover: vi.fn(),
  };
});

afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  root = undefined;
  host?.remove();
  document.body.innerHTML = '';
});

async function mount(node: React.ReactElement, route: Route) {
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  await act(async () =>
    root!.render(
      <Nav.Provider value={{ route, go, theme: 'light', toggleTheme: vi.fn(), openPalette: vi.fn(), openAI: vi.fn() }}>
        {node}
      </Nav.Provider>,
    ),
  );
}

describe('W1 DevDetail approved actions & QuotationEditor version prefill', () => {
  it('shows 发起报价 and 直接下单 only when version is approved and user has permission', async () => {
    const dev = state.devs[0];
    const version = state.versions.find(v => v.devId === dev.id)!;
    const domain = developmentDomain(dev.values) === 'fabric' ? 'fabric' : 'garment';
    version.confirmations = [];
    await mount(<DevDetailPage />, { view: 'development/detail', id: dev.id, versionId: version.id });
    expect(queryByRole(host, 'button', { name: '发起报价' })).toBeNull();
    expect(queryByRole(host, 'button', { name: '直接下单' })).toBeNull();

    version.confirmations = [
      { id: 'cf-1', result: 'approved', confirmer: '客户', organization: dev.customer, confirmedAt: '2026-10-15T08:00:00.000Z', basis: '邮件', originalText: 'OK', recordedAt: '2026-10-15T08:00:00.000Z', recordedBy: '顾言' },
    ];
    await act(async () => root!.unmount());
    await mount(<DevDetailPage />, { view: 'development/detail', id: dev.id, versionId: version.id });
    await act(async () => getByRole(host, 'button', { name: '发起报价' }).click());
    expect(go).toHaveBeenCalledWith('quotations', undefined, { section: 'version:' + version.id, customerId: dev.customerId || undefined });
    await act(async () => getByRole(host, 'button', { name: '直接下单' }).click());
    expect(go).toHaveBeenCalledWith('orders/new', undefined, { versionId: version.id, customerId: dev.customerId || undefined, section: domain });

    bridge.perms.delete('quotations:write');
    await act(async () => root!.unmount());
    await mount(<DevDetailPage />, { view: 'development/detail', id: dev.id, versionId: version.id });
    expect(queryByRole(host, 'button', { name: '发起报价' })).toBeNull();
    expect(queryByRole(host, 'button', { name: '直接下单' })).not.toBeNull();
  });

  it('prefills QuotationEditor from section=version:<id> with customer, source, specs and legal unit', async () => {
    const fabricDev = state.devs.find(d => developmentDomain(d.values) === 'fabric')!;
    fabricDev.customerId = state.customers[0].id;
    fabricDev.customer = state.customers[0].name;
    const version = state.versions.find(v => v.devId === fabricDev.id)!;
    const QuotationPage = MARKET_PAGES.quotations;
    await mount(<QuotationPage />, { view: 'quotations', section: 'version:' + version.id, customerId: fabricDev.customerId });
    expect((host.querySelector('[aria-label="客户"]') as HTMLSelectElement).value).toBe(fabricDev.customerId);
    // 填完必填商业条件进入第二步核查预填的条目
    const fill = async (label: string, value: string) => {
      const node = host.querySelector(`[aria-label="${label}"]`) as HTMLInputElement | HTMLSelectElement;
      await act(async () => {
        const proto = node.tagName === 'SELECT' ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
        Object.getOwnPropertyDescriptor(proto, 'value')!.set!.call(node, value);
        node.dispatchEvent(new Event('input', { bubbles: true }));
        node.dispatchEvent(new Event('change', { bubbles: true }));
      });
    };
    await fill('贸易术语', 'FOB');
    await fill('贸易术语指定地点', '上海');
    await fill('付款条件', 'T/T 30% 定金，70% 发货前付清');
    await act(async () => getByRole(host, 'button', { name: '下一步' }).click());
    expect((host.querySelector('[aria-label="条目1来源"]') as HTMLSelectElement).value).toBe('v:' + version.id);
    expect((host.querySelector('[aria-label="条目1品名"]') as HTMLInputElement).value).toBe(fabricDev.name);
    expect((host.querySelector('[aria-label="条目1单位"]') as HTMLSelectElement).value).toBe('米');
  });
});

describe('W2 QuotationsPage convert dialog enhancements', () => {
  it('defaults tradeScope to domestic for CNY non-incoterm quotation and sends optional fields', async () => {
    state.email.accounts.push({ id: 'real-acc', address: 'sales@co.example', label: '工作邮箱', provider: 'imap', connection: 'imap', ownerId: 'demo-sales', visibility: 'company', status: 'connected' } as never);
    state.email.messages.push({ id: 'mail-confirm-1', accountId: 'real-acc', folder: 'inbox', from: { name: 'Buyer', address: 'buyer@co.example' }, to: [], cc: [], subject: '国内下单确认', snippet: '', body: '', at: '2026-10-15T00:00:00Z', read: true, attachments: [], links: [{ kind: 'customer', id: state.customers[0].id }] } as never);
    state.market.quotations.push({
      id: 'qt-dom',
      code: 'QT-DOM-1',
      customerId: state.customers[0].id,
      currency: 'CNY',
      season: 'AW27',
      validUntil: '2026-12-31',
      deliveryTerms: '送货上门 杭州',
      paymentTerms: 'T/T 30% 定金，70% 发货前付清',
      status: 'Accepted',
      lines: [{ id: 'ql-1', productId: '', sourceDevId: '', sourceVersionId: '', name: '面料A', style: 'F-A', specification: '', qty: '100', unit: '米', price: '30', amount: '3000.00', cost: '20' }],
      total: '3000.00',
      deliveryEvidence: '微信',
      responseEvidence: '客户确认',
      approval: null,
      convertedOrderId: null,
      fileIds: [],
      note: '',
      createdAt: '2026-10-01T00:00:00Z',
      updatedAt: '2026-10-01T00:00:00Z',
    } as never);
    const QuotationPage = MARKET_PAGES.quotations;
    await mount(<QuotationPage />, { view: 'quotations', id: 'qt-dom', detail: 'full' });
    await act(async () => getByRole(host, 'button', { name: '核对并转订单' }).click());
    const dialog = getByRole(document.body, 'dialog');
    expect((dialog.querySelector('[aria-label="贸易类型"]') as HTMLSelectElement).value).toBe('domestic');
    const setVal = async (label: string, val: string) => {
      const node = dialog.querySelector(`[aria-label="${label}"]`) as HTMLInputElement;
      await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(node, val);
        node.dispatchEvent(new Event('input', { bubbles: true }));
        node.dispatchEvent(new Event('change', { bubbles: true }));
      });
    };
    await setVal('本次订单交期', '2026-12-15');
    await setVal('PO / 合同号', 'PO-CN-88');
    await act(async () => getByRole(dialog, 'button', { name: '关联已同步确认邮件' }).click());
    const mailCheckbox = dialog.querySelector('[data-confirmation-email-picker] label.mist-check input[type="checkbox"]') as HTMLInputElement | null;
    expect(mailCheckbox).toBeTruthy();
    await act(async () => mailCheckbox!.click());
    await act(async () => getByRole(dialog, 'button', { name: '创建订单草稿' }).click());
    expect(bridge.current.run).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'market.quotation.convert',
        payload: expect.objectContaining({
          id: 'qt-dom',
          tradeScope: 'domestic',
          poNumber: 'PO-CN-88',
          season: 'AW27',
          confirmationEmailIds: ['mail-confirm-1'],
        }),
      }),
      { expectedRevision: 1 },
    );
  });
});

describe('W5/W9 CustomerPage 360, Supplier payables deep-link & Opportunity handoff', () => {
  it('renders quick actions, quotes/shipments tabs, and deep-links receivables to open customer view', async () => {
    const customer = state.customers[0];
    state.market.quotations.push({
      id: 'qt-c360',
      code: 'QT-C360',
      customerId: customer.id,
      currency: 'USD',
      season: 'SS27',
      validUntil: '2026-12-31',
      deliveryTerms: 'FOB 上海',
      paymentTerms: 'TT',
      status: 'Sent',
      lines: [{ id: 'l1', productId: '', sourceDevId: '', sourceVersionId: '', name: '羊毛衫', style: 'S1', specification: '', qty: '10', unit: '件', price: '50', amount: '500.00', cost: '20' }],
      total: '500.00',
      deliveryEvidence: '邮件',
      responseEvidence: '',
      approval: null,
      convertedOrderId: null,
      fileIds: [],
      note: '',
      createdAt: '2026-10-01T00:00:00Z',
      updatedAt: '2026-10-01T00:00:00Z',
    } as never);
    state.fulfillment.shipments.push(
      { id: 'shp-active', code: 'SHP-LIVE', customerId: customer.id, customer: customer.name, domain: 'garment', consignee: 'Consignee A', mode: 'sea', portOfLoading: '上海', portOfDischarge: '汉堡', incoterm: 'FOB', plannedDate: '2026-11-20', booking: '', lines: [], note: '', fileIds: [], state: 'ready', requestedBy: '顾言', requesterId: 'demo-sales', createdAt: '2026-10-10T00:00:00Z' },
      { id: 'shp-cancelled', code: 'SHP-VOID', customerId: customer.id, customer: customer.name, domain: 'garment', consignee: 'Consignee B', mode: 'sea', portOfLoading: '上海', portOfDischarge: '汉堡', incoterm: 'FOB', plannedDate: '2026-11-21', booking: '', lines: [], note: '', fileIds: [], state: 'cancelled', requestedBy: '顾言', requesterId: 'demo-sales', createdAt: '2026-10-10T00:00:00Z' },
    );
    await mount(<CustomerPage />, { view: 'crm', id: customer.id, customerId: customer.id });

    await act(async () => getByRole(host, 'button', { name: '新建报价' }).click());
    expect(go).toHaveBeenCalledWith('quotations', undefined, { customerId: customer.id, section: 'new-for-customer' });
    await act(async () => getByRole(host, 'button', { name: '新建订单' }).click());
    expect(go).toHaveBeenCalledWith('orders/new', undefined, { customerId: customer.id });

    // 应收余额深链
    const receivableCard = [...host.querySelectorAll('.mist-stat')].find(el => el.textContent?.includes('应收余额')) as HTMLElement;
    await act(async () => receivableCard.click());
    expect(go).toHaveBeenCalledWith('payment-vouchers', undefined, { section: 'open', customerId: customer.id });

    // 报价 Tab
    await act(async () => getByRole(host, 'tab', { name: /^报价/ }).click());
    expect(host.textContent).toContain('QT-C360');
    const quoteRow = [...host.querySelectorAll('.mist-tr, tr, [role="row"]')].find(tr => tr.textContent?.includes('QT-C360')) as HTMLElement;
    await act(async () => quoteRow.click());
    expect(go).toHaveBeenCalledWith('quotations', 'qt-c360', { customerId: customer.id, detail: 'full' });

    // 在途出运 Tab（排除 cancelled）
    await act(async () => getByRole(host, 'tab', { name: /^在途出运/ }).click());
    expect(host.textContent).toContain('SHP-LIVE');
    expect(host.textContent).not.toContain('SHP-VOID');
    const shpRow = [...host.querySelectorAll('.mist-tr, tr, [role="row"]')].find(tr => tr.textContent?.includes('SHP-LIVE')) as HTMLElement;
    await act(async () => shpRow.click());
    expect(go).toHaveBeenCalledWith('shipments', 'shp-active', { detail: 'full', customerId: customer.id });

    // 记跟进直接弹出记录跟进弹窗
    await act(async () => getByRole(host, 'button', { name: '记跟进' }).click());
    expect(getByRole(document.body, 'dialog', { name: '记录跟进' })).toBeTruthy();
  });

  it('deep-links supplier payable block to section=payables', async () => {
    const supplier = state.market.suppliers[0] || {
      id: 'sup-1', code: 'SUP-1', name: '示例工厂', type: '织造', country: 'CN', address: '绍兴', capabilities: '织造', capacity: 1000, capacityUnit: '米', leadDays: 10, status: 'active' as const, blockReason: '', contacts: [], fileIds: [], note: '', createdAt: '2026-10-01T00:00:00Z', updatedAt: '2026-10-01T00:00:00Z',
    };
    if (!state.market.suppliers.length) state.market.suppliers.push(supplier);
    const payablesRoot = state as MistState & { payables?: { bills: unknown[]; payments: unknown[]; allocations: unknown[] } };
    payablesRoot.payables ||= { bills: [], payments: [], allocations: [] };
    payablesRoot.payables.bills.push({
      id: 'ap-bill-1',
      code: 'AP-26-001',
      supplierId: supplier.id,
      supplier: supplier.name,
      currency: 'CNY',
      amount: 1000,
      date: '2026-10-10',
      due: '2026-11-10',
      invoiceNo: 'INV-AP-1',
      state: 'open',
      lines: [],
      note: '',
      fileIds: [],
      createdAt: '2026-10-10T00:00:00Z',
      createdBy: '顾言',
    });
    const SupplierPage = MARKET_PAGES.suppliers;
    bridge.perms.add('vouchers:read');
    await mount(<SupplierPage />, { view: 'suppliers', id: supplier.id, detail: 'full' });
    const link = [...host.querySelectorAll('button')].find(b => b.textContent?.trim() === '应付待办')!;
    expect(link).toBeTruthy();
    await act(async () => link.click());
    expect(go).toHaveBeenCalledWith('payment-vouchers', undefined, { section: `payables:supplier:${supplier.id}` });
  });

  it('W9 opportunity drawer forwards approved linked dev version when quoting and carries customerId', async () => {
    const customer = state.customers[0];
    const dev = state.devs[0];
    dev.customerId = customer.id;
    const version = state.versions.find(v => v.devId === dev.id)!;
    dev.currentVersionId = version.id;
    version.confirmations = [
      { id: 'cf-opp', result: 'approved', confirmer: '客户', organization: customer.name, confirmedAt: '2026-10-15T00:00:00Z', basis: '邮件', originalText: 'OK', recordedAt: '2026-10-15T00:00:00Z', recordedBy: '顾言' },
    ];
    state.crm.opportunities.push({
      id: 'opp-w9',
      customerId: customer.id,
      title: '秋季大衣项目',
      domain: 'garment',
      stage: 'sampling',
      amount: '50000',
      currency: 'USD',
      expectedDate: '2026-12-01',
      ownerId: 'demo-sales',
      owner: '顾言',
      devIds: [dev.id],
      quotationIds: [],
      orderIds: [],
      note: '',
      lossReason: '',
      history: [{ from: null, to: 'sampling', at: '2026-10-10T00:00:00Z', actor: '顾言', note: '' }],
      createdAt: '2026-10-10T00:00:00Z',
      updatedAt: '2026-10-10T00:00:00Z',
    });
    await mount(<CustomerPage />, { view: 'crm', id: customer.id, customerId: customer.id, section: 'opportunities' });
    const row = [...host.querySelectorAll('.mist-tr, tr, [role="row"]')].find(tr => tr.textContent?.includes('秋季大衣项目')) as HTMLElement;
    await act(async () => row.click());
    const drawer = getByRole(document.body, 'dialog', { name: '秋季大衣项目' });
    await act(async () => getByRole(drawer, 'button', { name: '发起报价' }).click());
    expect(go).toHaveBeenCalledWith('quotations', undefined, { customerId: customer.id, section: 'version:' + version.id });
    await act(async () => getByRole(drawer, 'button', { name: '发起开发' }).click());
    expect(go).toHaveBeenCalledWith('development/new', undefined, { customerId: customer.id, section: 'garment' });
  });
});

describe('L3 OrderDetailPage domestic delivery label', () => {
  it('shows 国内交付方式 / 地点 for domestic orders and 贸易术语 / 地点 for export orders', async () => {
    const order = state.orders.find(o => o.governance?.contract.kind !== 'internal')!;
    order.tradeScope = 'domestic';
    await mount(<OrderDetailPage />, { view: 'orders/detail', id: order.id });
    expect(host.textContent).toContain('国内交付方式 / 地点');
    expect(host.textContent).not.toContain('贸易术语 / 地点');

    delete order.tradeScope;
    await act(async () => root!.unmount());
    await mount(<OrderDetailPage />, { view: 'orders/detail', id: order.id });
    expect(host.textContent).toContain('贸易术语 / 地点');
    expect(host.textContent).not.toContain('国内交付方式 / 地点');
  });
});
