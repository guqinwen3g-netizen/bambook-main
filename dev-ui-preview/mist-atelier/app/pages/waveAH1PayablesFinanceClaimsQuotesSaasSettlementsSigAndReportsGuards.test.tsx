// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, getAllByRole, getByRole, queryByRole } from '@testing-library/dom';
import { MistRoot, ToastProvider } from '../../../../components/mist';
import { PageNavigationGuardContext, usePageNavigationController } from '../../../../components/mist/pageNavigation';
import { setInterfaceLanguage } from '../../../../services/interfaceLanguage';
import { createMistState, type MistContext, type MistState } from '../../../../server/src/shared/mistWorkspace';
import { MIST_FINANCE_SCOPES } from '../../../../server/src/shared/mistFinancePermissions';
import { PAYMENT_REQUEST_SCOPES } from '../../../../server/src/shared/mistPayables';
import { View } from '../../../../types';
import { Nav, type Route } from '../nav';

const env = vi.hoisted(() => ({
  state: null as MistState | null,
  workspace: { id: 'ws-ah1', revision: 1, ownerId: 'user-ah1', access: { companyLibrary: true, hidden: [] } } as any,
  loading: false,
  saving: false,
  pending: null as any,
  pendingCreate: null as any,
  error: '',
  run: vi.fn(),
  refresh: vi.fn(),
  recover: vi.fn(),
  dismissError: vi.fn(),
  uploadFile: vi.fn(),
  downloadFile: vi.fn(),
  readFile: vi.fn(),
  fileUrl: vi.fn(() => ''),
  user: { id: 'user-ah1', displayName: 'AH1 Tester' },
  sessionKey: 'ah1-session',
  localMode: false,
  permissions: new Set<string>(),
  deniedViews: new Set<View>(),
}));

vi.mock('../runtime/workspace', () => ({
  useMistWorkspace: () => env,
  useOptionalMistWorkspace: () => env,
  mistApiRequest: vi.fn(),
}));
vi.mock('../runtime/auth', () => {
  const session = () => ({
    user: env.user,
    sessionKey: env.sessionKey,
    localMode: env.localMode,
    hasPermission: (p: string) => env.permissions.has(p),
    hasRole: () => false,
    canAccessView: (view: View) => !env.deniedViews.has(view),
  });
  return { useMistSession: session, useOptionalMistSession: session };
});
vi.mock('../runtime/reviews', () => ({ useOptionalMistReviews: () => null }));

import { FinancePayables } from './FinancePayables';
import { FinancePage } from './FinancePage';
import { FinanceDevBilling } from './FinanceDevBilling';
import { SettlementSubmitDialog } from './FinanceSettlements';
import { QuoteMarginFloorPanel } from './modules/QuoteMarginFloorPanel';
import { PricingParamsPanel } from './modules/PricingParamsPanel';
import { buildOrderMargin, buildOrderMarginCny, PlatformReportsPage } from './modules/PlatformReports';
import { costEvidenceRows } from './modules/CostEvidence';
import { PlatformSourceOrder } from './modules/platformShared';
import { RelationWorkbench } from './modules/RelationsPage';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;
let ctx: MistContext;
const go = vi.fn();

const setVal = async (el: HTMLInputElement | HTMLTextAreaElement, value: string) => {
  await act(async () => {
    const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, 'value')!.set!.call(el, value);
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
  });
};

function wrap(node: React.ReactNode, route: Route = { view: 'payment-vouchers' }) {
  return (
    <MistRoot>
      <ToastProvider>
        <Nav.Provider value={{ route, go, theme: 'light', toggleTheme: vi.fn(), openPalette: vi.fn(), openAI: vi.fn() } as any}>
          {node}
        </Nav.Provider>
      </ToastProvider>
    </MistRoot>
  );
}

function makeOrderAndPurchase(state: MistState, overrides?: { quantity?: number; price?: number; currency?: string; orderCurrency?: string }) {
  const orderId = 'ord-ah1';
  const orderCurrency = overrides?.orderCurrency ?? 'USD';
  state.orders.push({
    id: orderId,
    code: 'SO-AH1-001',
    customerId: 'cust-ah1',
    customer: 'Nordic Buyer',
    type: 'fabric',
    season: 'AW26',
    currency: orderCurrency,
    amount: 10000,
    due: '2026-12-20',
    owner: 'AH1 Tester',
    ownerId: 'user-ah1',
    state: '生产中',
    tone: 'accent',
    progress: 40,
    createdAt: '2026-10-10T08:00:00Z',
    governance: { status: 'approved', contract: { kind: 'external' } },
  } as any);
  state.fulfillment.purchases.push({
    id: 'po-ah1',
    code: 'PO-AH1-001',
    orderId,
    lineId: 'line-ah1',
    kind: 'material',
    domain: 'fabric',
    supplierId: 'sup-ah1',
    supplier: 'Mill Beta',
    description: 'Wool Melton',
    quantity: overrides?.quantity ?? 100,
    unit: '米',
    price: overrides?.price ?? 50,
    currency: overrides?.currency ?? orderCurrency,
    due: '2026-11-30',
    terms: '月结30天',
    destination: '上海仓',
    note: '',
    fileIds: [],
    state: 'approved',
    requesterId: 'user-ah1',
    createdBy: 'AH1 Tester',
    createdAt: '2026-10-11T08:00:00Z',
    reviewerIds: [],
    configVersions: {},
    received: 0,
  } as any);
}

beforeEach(() => {
  setInterfaceLanguage('zh-CN');
  let seq = 0;
  ctx = { id: () => `ah1-${++seq}`, actorName: 'AH1 Tester', now: '2026-12-28T04:00:00Z' };
  env.state = createMistState(ctx, 'empty');
  env.workspace = { id: 'ws-ah1', revision: 1, ownerId: 'user-ah1', access: { companyLibrary: true, hidden: [] } };
  env.loading = false;
  env.saving = false;
  env.pending = null;
  env.pendingCreate = null;
  env.error = '';
  env.run = vi.fn().mockResolvedValue({ revision: 2, result: {} });
  env.refresh = vi.fn();
  env.recover = vi.fn();
  env.dismissError = vi.fn();
  env.permissions = new Set<string>();
  env.deniedViews = new Set<View>();
  go.mockReset();
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => {
    root.unmount();
  });
  host.remove();
});

describe('Wave AH1 frontend guards', () => {
  it('AH1-01 [P0]: FinancePayables allows payables:request without vouchers:write to open request dialog and closes it upon revocation', async () => {
    env.permissions = new Set([PAYMENT_REQUEST_SCOPES.create]);
    env.state!.market.suppliers.push({
      id: 'sup-ah1', code: 'SUP-01', name: 'Mill Beta', type: '面料厂', country: 'CN', address: 'Zone 1',
      capabilities: '', capacity: 1000, capacityUnit: '米', leadDays: 15, status: 'active', contacts: [], fileIds: [], note: '',
      createdAt: ctx.now, updatedAt: ctx.now,
    } as any);
    env.state!.payables.bills.push({
      id: 'bill-ah1', code: 'BILL-01', supplierId: 'sup-ah1', supplierName: 'Mill Beta', currency: 'CNY',
      invoiceNo: 'INV-SUP-01', invoiceDate: '2026-10-15', due: '2026-11-15', dueBasis: '月结30天', terms: ['月结30天'], amount: 5000, taxAmount: 0,
      open: 5000, state: 'open', lines: [], note: '', fileIds: [], createdAt: ctx.now, registeredAt: ctx.now, registeredBy: 'AH1 Tester', actor: 'AH1 Tester',
    } as any);

    await act(async () => {
      root.render(wrap(<FinancePayables />, { view: 'payment-vouchers', section: 'payables', id: 'bill-ah1', detail: 'full' }));
    });
    const reqBtn = getByRole(host, 'button', { name: /申请付款/ });
    await act(async () => {
      reqBtn.click();
    });
    expect(queryByRole(document.body, 'dialog')).not.toBeNull();

    // Revoke payables:request -> dialog closes cleanly
    env.permissions = new Set();
    await act(async () => {
      root.render(wrap(<FinancePayables />, { view: 'payment-vouchers', section: 'payables', id: 'bill-ah1', detail: 'full' }));
    });
    expect(queryByRole(document.body, 'dialog')).toBeNull();
  });

  it('AH1-02 [P0]: FinancePage releases dirty receipt unsaved guard when state becomes unavailable or route switches to records detail', async () => {
    env.permissions = new Set([MIST_FINANCE_SCOPES.voucher, MIST_FINANCE_SCOPES.reconcile]);
    let controller: ReturnType<typeof usePageNavigationController> | null = null;
    function Harness({ route }: { route: Route }) {
      const ctrl = usePageNavigationController();
      controller = ctrl;
      return (
        <PageNavigationGuardContext.Provider value={ctrl.register}>
          {wrap(<FinancePage />, route)}
        </PageNavigationGuardContext.Provider>
      );
    }

    await act(async () => {
      root.render(<Harness route={{ view: 'payment-vouchers' }} />);
    });
    const openReceiptBtn = getAllByRole(host, 'button', { name: /登记到账/ })[0];
    await act(async () => {
      openReceiptBtn.click();
    });
    const dialog = getByRole(document.body, 'dialog');
    const payerInput = dialog.querySelector('input[type="text"], input:not([type])') as HTMLInputElement;
    expect(payerInput).not.toBeNull();
    await setVal(payerInput, 'Nordic Buyer');
    expect(controller!.hasGuard()).toBe(true);

    // State becomes null -> guard must release instead of deadlocking navigation
    env.state = null;
    await act(async () => {
      root.render(<Harness route={{ view: 'payment-vouchers' }} />);
    });
    expect(controller!.hasGuard()).toBe(false);
  });

  it('AH1-06 [P1]: QuoteMarginFloorPanel and PricingParamsPanel release unsaved guards when admin permission is revoked', async () => {
    env.permissions = new Set(['quotations:admin', 'pricing:admin']);
    let ctrlMargin: ReturnType<typeof usePageNavigationController> | null = null;
    let ctrlPricing: ReturnType<typeof usePageNavigationController> | null = null;

    function MarginHarness() {
      const ctrl = usePageNavigationController();
      ctrlMargin = ctrl;
      return <PageNavigationGuardContext.Provider value={ctrl.register}>{wrap(<QuoteMarginFloorPanel />, { view: 'quotations' })}</PageNavigationGuardContext.Provider>;
    }
    await act(async () => {
      root.render(<MarginHarness />);
    });
    const marginInputs = host.querySelectorAll('input');
    expect(marginInputs.length).toBeGreaterThan(0);
    await setVal(marginInputs[0] as HTMLInputElement, '18');
    expect(ctrlMargin!.hasGuard()).toBe(true);

    env.permissions = new Set();
    await act(async () => {
      root.render(<MarginHarness />);
    });
    expect(ctrlMargin!.hasGuard()).toBe(false);

    env.permissions = new Set(['pricing:admin']);
    function PricingHarness() {
      const ctrl = usePageNavigationController();
      ctrlPricing = ctrl;
      return <PageNavigationGuardContext.Provider value={ctrl.register}>{wrap(<PricingParamsPanel />, { view: 'pricing' })}</PageNavigationGuardContext.Provider>;
    }
    await act(async () => {
      root.render(<PricingHarness />);
    });
    const pricingInputs = host.querySelectorAll('input');
    expect(pricingInputs.length).toBeGreaterThan(0);
    await setVal(pricingInputs[0] as HTMLInputElement, '22');
    expect(ctrlPricing!.hasGuard()).toBe(true);

    env.permissions = new Set();
    await act(async () => {
      root.render(<PricingHarness />);
    });
    expect(ctrlPricing!.hasGuard()).toBe(false);
  });

  it('AH1-10 [P1]: SettlementSubmitDialog eliminates 0.1+0.2-0.3 float drift on rejected/returned quantities', async () => {
    makeOrderAndPurchase(env.state!, { quantity: 10, price: 100, currency: 'CNY', orderCurrency: 'CNY' });
    env.state!.fulfillment.purchases[0].received = 1;
    env.state!.fulfillment.receipts.push({
      id: 'rcpt-1', purchaseId: 'po-ah1', quantity: 1, rejected: 0.3, date: '2026-10-12', location: 'A1', at: ctx.now, actor: 'AH1 Tester',
      returns: [
        { id: 'ret-1', disposition: 'noReplace', quantity: 0.1, at: ctx.now, actor: 'AH1 Tester', note: 'short' },
        { id: 'ret-2', disposition: 'replace', quantity: 0.2, at: ctx.now, actor: 'AH1 Tester', note: 'remake' },
      ],
    } as any);

    await act(async () => {
      root.render(wrap(
        <SettlementSubmitDialog
          open
          state={env.state}
          initialPurchaseId="po-ah1"
          busy={false}
          canSettle
          failure=""
          onClose={vi.fn()}
          execute={vi.fn()}
          onDone={vi.fn()}
        />,
        { view: 'payment-vouchers', section: 'payables' },
      ));
    });
    const bodyText = document.body.textContent || '';
    // Exact 0 openUnits (0.3 - 0.1 - 0.2 === 0 in 1e4 integer units) -> must NOT display false unreturned warning
    expect(bodyText).not.toContain('拒收未登记退换');
    expect(bodyText).toContain('0.1');
  });

  it('AH1-07 [P1]: RelationWorkbench closes open relation editor when customer becomes masked in manageableCustomerIds', async () => {
    env.permissions = new Set(['relations:write']);
    env.workspace = {
      id: 'ws-ah1', revision: 1, ownerId: 'user-ah1',
      access: { companyLibrary: true, hidden: [], manageableCustomerIds: ['cust-ah1'] },
    };
    env.state!.customers.push({
      id: 'cust-ah1', code: 'C-01', name: 'Nordic Buyer', country: 'SE', city: 'Stockholm', industry: 'Apparel',
      owner: 'AH1 Tester', ownerId: 'user-ah1', grade: 'A', currency: 'USD', terms: 'TT 30', incoterm: 'FOB',
      categories: '面料', creditLimit: 10000, since: '2026-01-01',
    } as any);
    env.state!.market.relations.push({
      id: 'rel-ah1', name: 'Nordic Buyer', category: 'Customer', customerId: 'cust-ah1', supplierId: '',
      country: 'SE', address: 'Stockholm', aliases: [], status: 'active', contacts: [], fileIds: [], note: '',
      createdAt: ctx.now, updatedAt: ctx.now,
    } as any);

    await act(async () => {
      root.render(wrap(<RelationWorkbench attachments={() => null} history={() => null} />, { view: 'relations', id: 'rel-ah1', detail: 'full' }));
    });
    const editBtn = getByRole(host, 'button', { name: /编辑档案/ });
    await act(async () => { editBtn.click(); });
    expect(queryByRole(document.body, 'dialog')).not.toBeNull();

    // Customer becomes masked (removed from manageableCustomerIds) while user lacks relations:admin -> dialog closes cleanly
    env.workspace = {
      id: 'ws-ah1', revision: 2, ownerId: 'user-ah1',
      access: { companyLibrary: true, hidden: [], manageableCustomerIds: [] },
    };
    await act(async () => {
      root.render(wrap(<RelationWorkbench attachments={() => null} history={() => null} />, { view: 'relations', id: 'rel-ah1', detail: 'full' }));
    });
    expect(queryByRole(document.body, 'dialog')).toBeNull();
  });

  it('AH1-12 [P1]: buildOrderMargin, buildOrderMarginCny, and costEvidenceRows degrade gracefully on corrupt/overflow purchase amounts', () => {
    makeOrderAndPurchase(env.state!, { quantity: 1e12, price: 1e8, currency: 'USD', orderCurrency: 'USD' });
    env.state!.fxPeriodRates = [{ id: 'fx-1', month: '2026-12', currency: 'USD', rate: 7.2, recordedAt: ctx.now, actor: 'AH1 Tester' } as any];

    const origMargin = buildOrderMargin(env.state!);
    expect(origMargin).toHaveLength(1);
    expect(origMargin[0].status).toBe('dataerror');
    expect(origMargin[0].margin).toBeNull();

    const cnyMargin = buildOrderMarginCny(env.state!, 'period', '2026-12', '2026-12-28');
    expect(cnyMargin).toHaveLength(1);
    expect(cnyMargin[0].status).toBe('dataerror');
    expect(cnyMargin[0].costCny).toBeNull();
    expect(cnyMargin[0].marginEx).toBeNull();

    const evidence = costEvidenceRows(env.state!);
    const commitment = evidence.find(r => r.kind === 'commitment');
    expect(commitment).toBeDefined();
    expect(Number.isNaN(commitment!.amount)).toBe(true);
    expect(commitment!.state).toBe('金额待核对');
  });

  it('AH1-13 [P2]: PlatformReportsPage, FinanceDevBilling, and PlatformSourceOrder hide cross-module links when canAccessView denies target view', async () => {
    makeOrderAndPurchase(env.state!);
    env.state!.invoices.push({
      id: 'inv-dev-1', code: 'CI-DEV-01', devId: 'dev-1', orderId: '', customerId: 'cust-ah1',
      customer: 'Nordic Buyer', due: '2026-12-30', amount: 800, open: 800, currency: 'USD',
      financeStatus: 'pending', issuedAt: '2026-12-01',
    } as any);
    env.permissions = new Set(['reports:admin', 'relations:read']);
    env.deniedViews = new Set([View.CRM, View.Orders, View.Invoices]);

    await act(async () => {
      root.render(wrap(
        <>
          <PlatformReportsPage />
          <FinanceDevBilling state={env.state!} canInvoice={false} busy={false} execute={vi.fn()} />
          <PlatformSourceOrder id="ord-ah1" />
        </>,
        { view: 'reports', section: 'sales' },
      ));
    });

    // Customer name in sales table, invoice code in FinanceDevBilling, and order code in PlatformSourceOrder must NOT be buttons/links
    expect(queryByRole(host, 'button', { name: /Nordic Buyer/ })).toBeNull();
    expect(queryByRole(host, 'button', { name: /CI-DEV-01/ })).toBeNull();
    expect(queryByRole(host, 'button', { name: /SO-AH1-001/ })).toBeNull();
    expect(host.textContent).toContain('Nordic Buyer');
    expect(host.textContent).toContain('CI-DEV-01');
    expect(host.textContent).toContain('SO-AH1-001');
  });
});
