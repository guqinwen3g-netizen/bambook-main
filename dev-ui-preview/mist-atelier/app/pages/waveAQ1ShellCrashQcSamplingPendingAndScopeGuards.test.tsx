// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent } from '@testing-library/dom';
import { MistRoot, ToastProvider } from '../../../../components/mist';
import { PageNavigationGuardContext, usePageNavigationController } from '../../../../components/mist/pageNavigation';
import { createMistState, type MistContext, type MistState } from '../../../../server/src/shared/mistWorkspace';
import { mistWorkQueue } from '../runtime/workQueue';
import { AqlCard, FabricInspectionCard, GarmentChecksCard, emptyAql, emptyFabric, emptyGarmentChecks } from './modules/QcSampling';

const mocks = vi.hoisted(() => ({
  session: {
    status: 'authenticated',
    sessionKey: 'sess-aq1-a',
    user: { id: 'u-1', displayName: 'Ops User', companyId: 'co-1' },
    hasPermission: (_p: string) => true,
    canAccessView: (_v: string) => true,
    localMode: false,
  } as any,
  workspace: {
    state: null as MistState | null,
    workspace: { id: 'ws-aq1', revision: 1, name: 'Test Co', access: { hidden: [] as any[] } },
    loading: false,
    saving: false,
    pending: null as any,
    pendingCreate: null as any,
    error: '',
    run: vi.fn(async () => ({ id: 'r1', revision: 2, result: {} })),
    refresh: vi.fn(async () => {}),
    uploadFile: vi.fn(),
    downloadFile: vi.fn(),
  } as any,
  nav: {
    route: { view: 'payment-vouchers' } as any,
    go: vi.fn(),
    back: vi.fn(),
    canBack: false,
  } as any,
}));

vi.mock('../runtime/auth', () => ({
  useMistSession: () => mocks.session,
  useOptionalMistSession: () => mocks.session,
}));

vi.mock('../runtime/workspace', () => ({
  useMistWorkspace: () => mocks.workspace,
  useOptionalMistWorkspace: () => mocks.workspace,
}));

vi.mock('../nav', () => ({
  useNav: () => mocks.nav,
  Nav: React.createContext(null),
}));

import { FinanceLedgers } from './FinanceLedgers';
import { BatchProposalConfirmDialog } from './AgentProposalDialog';
import { DevSampleFormsCard } from './DevSampleForms';
import { OrderActualCostPanel } from './modules/OrderActualCostPanel';
import { OrderSourceDialog } from './OrderSourceDialog';

function makeCtx(): MistContext {
  let n = 0;
  return {
    id: () => `aq1-${++n}`,
    consumeBusinessNumber: (p: string) => `${p}-2026-${String(++n).padStart(4, '0')}`,
    now: '2026-10-20T08:00:00Z',
    actorId: 'u-1',
    actorName: 'Ops User',
    members: [{ id: 'u-1', name: 'Ops User', active: true, groups: ['fabric', 'garment'] }],
  };
}

function makeState(): MistState {
  const ctx = makeCtx();
  const state = createMistState(ctx, 'empty');
  state.settings.businessClock = { mode: 'fixed', at: '2026-10-20T08:00:00Z', timezone: 'Asia/Shanghai' };
  state.customers.push({
    id: 'cust-1', name: 'North Buyer', code: 'NB', country: 'SE', city: 'Stockholm', industry: 'Apparel',
    owner: 'Ops User', ownerId: 'u-1', grade: 'A', currency: 'USD', terms: 'TT 30', incoterm: 'FOB',
    categories: '面料', creditLimit: 100000, since: '2026-01-01',
  });
  state.market.suppliers.push({
    id: 'sup-1', code: 'S1', name: 'Mill Alpha', type: '面料厂', country: 'CN', address: 'Zone A',
    capabilities: '织造', capacity: 10000, capacityUnit: '米', leadDays: 15, status: 'active',
    contacts: [], fileIds: [], note: '', createdAt: ctx.now, updatedAt: ctx.now, bankAccounts: [],
  } as any);
  return state;
}

describe('Wave AQ1 FE shell crash, QC sampling, pending, masking, and scope guards', () => {
  let host: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
    mocks.session.sessionKey = 'sess-aq1-a';
    mocks.session.user = { id: 'u-1', displayName: 'Ops User', companyId: 'co-1' };
    mocks.session.hasPermission = () => true;
    mocks.session.canAccessView = () => true;
    mocks.workspace.workspace = { id: 'ws-aq1', revision: 1, name: 'Test Co', access: { hidden: [] } };
    mocks.workspace.saving = false;
    mocks.workspace.pending = null;
    mocks.workspace.pendingCreate = null;
    mocks.workspace.run = vi.fn(async () => ({ id: 'r1', revision: 2, result: {} }));
    mocks.nav.go = vi.fn();
  });

  afterEach(() => {
    act(() => { root.unmount(); });
    host.remove();
    vi.clearAllMocks();
  });

  it('AQ1-01: mistWorkQueue survives malformed payable bills, settlements, and fx records without crashing shell counts', () => {
    const state = makeState();
    state.payables = {
      ...(state.payables || { bills: [], payments: [], requests: [], settlements: [], plans: [], deductions: [], disposalReviews: [] }),
      bills: [{
        id: 'bill-bad', code: 'PB-BAD', supplierId: 'sup-1', supplier: 'Mill Alpha', currency: 'USD',
        amount: Number.MAX_SAFE_INTEGER, open: Number.MAX_SAFE_INTEGER, state: 'open', status: 'open',
        invoiceDate: '2026-10-01', due: '2026-11-01', registeredAt: '2026-10-01T00:00:00Z',
        lines: [{ purchaseId: 'po-1', amount: Number.MAX_SAFE_INTEGER }],
      } as any],
      settlements: [{
        id: 'st-bad', code: 'ST-BAD', purchaseId: 'po-1', purchaseCode: 'PO-1', supplier: 'Mill Alpha',
        currency: 'USD', amount: Number.NaN, state: 'pending', submittedAt: '2026-10-01T00:00:00Z',
        receiptIds: [], disputes: [],
      } as any],
    } as any;
    state.fulfillment.purchases.push({
      id: 'po-1', code: 'PO-1', orderId: 'ord-1', lineId: 'line-1', supplierId: 'sup-1', supplier: 'Mill Alpha',
      requesterId: 'u-1', state: 'approved', currency: 'USD', unit: '米', quantity: 100, price: Number.NaN,
      received: 0, kind: 'material', domain: 'fabric',
    } as any);
    state.fxRecords = [{
      id: 'fx-bad', code: 'FX-BAD', kind: 'lock', ref: 'LOCK-1', bankName: 'Bank', currency: 'USD',
      amount: Number.MAX_SAFE_INTEGER, rate: 7.2, localAmount: Number.MAX_SAFE_INTEGER, localCurrency: 'CNY',
      date: '2026-10-01', createdAt: '2026-10-01T00:00:00Z', actor: 'Ops',
    } as any];

    let items: ReturnType<typeof mistWorkQueue> = [];
    expect(() => {
      items = mistWorkQueue(state, {
        me: 'u-1',
        can: () => true,
        canRead: () => true,
        today: '2026-10-20',
      });
    }).not.toThrow();
    expect(items.some(i => i.id === 'settlement:st-bad')).toBe(true);
  });

  it('AQ1-02 & AQ1-06: FabricInspectionCard catches overflow cleanly and all QC sampling cards respect disabled', () => {
    const overflowFabric = {
      ...emptyFabric(),
      widthInches: '1e308',
      limit: '40',
      rolls: [{ roll: 'R1', dyeLot: 'D1', yards: '1e308', points: '10' }],
    };
    act(() => {
      root.render(
        <MistRoot>
          <ToastProvider>
            <AqlCard value={emptyAql(100)} onChange={() => {}} disabled />
            <FabricInspectionCard value={overflowFabric} onChange={() => {}} disabled />
            <GarmentChecksCard value={emptyGarmentChecks()} onChange={() => {}} disabled />
          </ToastProvider>
        </MistRoot>,
      );
    });
    const controls = [...host.querySelectorAll<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement | HTMLButtonElement>('input, select, textarea, button')];
    expect(controls.length).toBeGreaterThan(10);
    for (const el of controls) {
      expect(el.disabled).toBe(true);
    }
  });

  it('AQ1-03: FinanceLedgers isolates malformed ledger exceptions to a warning banner instead of crashing', () => {
    const state = makeState();
    state.payables = {
      ...(state.payables || { bills: [], payments: [], requests: [], settlements: [], plans: [], deductions: [], disposalReviews: [] }),
      bills: [{
        id: 'bill-overflow', code: 'PB-OVF', supplierId: 'sup-1', supplier: 'Mill Alpha', currency: 'USD',
        amount: 1e20, open: 1e20, state: 'open', invoiceDate: '2026-10-01', due: '2026-10-15',
        registeredAt: '2026-10-01T00:00:00Z', lines: [],
      } as any],
    } as any;
    mocks.workspace.state = state;

    act(() => {
      root.render(
        <MistRoot>
          <ToastProvider>
            <FinanceLedgers />
          </ToastProvider>
        </MistRoot>,
      );
    });
    expect(host.textContent).toContain('付款计划总览暂不可汇总');
  });

  it('AQ1-04: BatchProposalConfirmDialog locks recoverOriginal synchronously, disables checkboxes while recovering, and guards scope switch', async () => {
    const state = makeState();
    let resolveRecover!: (v: boolean) => void;
    const onRecoverOriginal = vi.fn(() => new Promise<boolean>(r => { resolveRecover = r; }));
    const run = vi.fn().mockRejectedValueOnce(Object.assign(new Error('网络中断'), { mistPendingCommand: true }));
    const proposals: any[] = [
      { id: 'p-1', state: 'pending', command: { type: 'task.create', payload: { title: 'Task A' } }, summary: 'Task A' },
      { id: 'p-2', state: 'pending', command: { type: 'task.create', payload: { title: 'Task B' } }, summary: 'Task B' },
    ];
    const renderDlg = (scopeKey = 'scope-1') => act(async () => {
      root.render(
        <MistRoot>
          <ToastProvider>
            <BatchProposalConfirmDialog
              open
              scopeKey={scopeKey}
              proposals={proposals}
              state={state}
              run={run}
              onClose={() => {}}
              onDone={() => {}}
              onRecoverOriginal={onRecoverOriginal}
            />
          </ToastProvider>
        </MistRoot>,
      );
    });

    await renderDlg('scope-1');
    const confirmBtn = [...document.body.querySelectorAll<HTMLButtonElement>('button')].find(b => b.textContent?.includes('确认执行'))!;
    await act(async () => { fireEvent.click(confirmBtn); });

    const recoverBtn = [...document.body.querySelectorAll<HTMLButtonElement>('button')].find(b => b.textContent?.includes('核对原请求'))!;
    expect(recoverBtn).toBeTruthy();

    // Synchronous double-click fires onRecoverOriginal only once
    await act(async () => {
      fireEvent.click(recoverBtn);
      fireEvent.click(recoverBtn);
    });
    expect(onRecoverOriginal).toHaveBeenCalledTimes(1);

    // Checkboxes disabled during recovering
    const checkboxes = [...document.body.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')];
    expect(checkboxes.length).toBeGreaterThan(0);
    for (const cb of checkboxes) expect(cb.disabled).toBe(true);

    // Switch scope while recovering -> late rejection/settlement must not crash or re-arm stale error
    await renderDlg('scope-2');
    await act(async () => { resolveRecover(false); });
  });

  it('AQ1-07: DevSampleFormsCard keeps open dialog intact on workspace pending while locking inputs, and closes on canWrite revocation', async () => {
    const state = makeState();
    const dev: any = { id: 'dev-1', code: 'DEV-1', name: 'Wool', values: { domain: 'fabric', color: 'Black' }, versionIds: ['v-1'] };
    const version: any = {
      id: 'v-1', devId: 'dev-1', label: 'R1-A', factory: 'Mill A', returnedAt: '2026-10-18T00:00:00Z',
      confirmations: [], dispatches: [{ id: 'd-1', sampleId: 's-1', sampleCode: 'SMP-1', form: '米样', quantity: 1, unit: '米', recipient: 'Buyer', trackingNo: '', fee: null, receipt: null }],
    };
    state.devs.push(dev);
    state.versions.push(version);
    mocks.workspace.state = state;

    let navAttempted = false;
    let triggerNav!: () => void;
    function Harness({ pending, canWrite }: { pending: boolean; canWrite: boolean }) {
      const navCtrl = usePageNavigationController();
      triggerNav = () => navCtrl.attempt(() => { navAttempted = true; });
      return (
        <PageNavigationGuardContext.Provider value={navCtrl.register}>
          <DevSampleFormsCard state={state} dev={dev} version={version} pending={pending} canWrite={canWrite} run={mocks.workspace.run} />
        </PageNavigationGuardContext.Provider>
      );
    }

    const renderHarness = (pending: boolean, canWrite: boolean) => act(async () => {
      root.render(<MistRoot><ToastProvider><Harness pending={pending} canWrite={canWrite} /></ToastProvider></MistRoot>);
    });

    await renderHarness(false, true);
    const feeBtn = [...host.querySelectorAll<HTMLElement>('button, a')].find(el => el.textContent?.includes('补登费用'))!;
    await act(async () => { fireEvent.click(feeBtn); });

    const dlg = document.body.querySelector('[role="dialog"]')!;
    expect(dlg).toBeTruthy();
    const amountInput = dlg.querySelector<HTMLInputElement>('input')!;
    await act(async () => { fireEvent.change(amountInput, { target: { value: '50' } }); });

    // Workspace pending locks inputs and suppresses dirty nav guard, but DOES NOT close the dialog
    await renderHarness(true, true);
    expect(document.body.querySelector('[role="dialog"]')).toBeTruthy();
    expect(document.body.querySelector('[role="dialog"] input')!.hasAttribute('disabled')).toBe(true);
    navAttempted = false;
    await act(async () => { triggerNav(); });
    expect(navAttempted).toBe(true);

    // Revoking write permission DOES auto-close the dialog
    await renderHarness(false, false);
    expect(document.body.querySelector('[role="dialog"]')).toBeNull();
  });

  it('AQ1-14: OrderActualCostPanel renders 采购成本：已隐藏 rather than 内部加成率：已隐藏 when costMasked without internal supply', async () => {
    const state = makeState();
    state.orders.push({
      id: 'ord-1', code: 'SO-MASK-1', customerId: 'cust-1', customer: 'North Buyer', type: 'fabric', season: 'AW26',
      currency: 'CNY', amount: 10000, qty: 100, due: '2026-12-01', owner: 'Ops User', ownerId: 'u-1',
      state: '生产中', tone: 'accent', progress: 50, createdAt: '2026-10-01T00:00:00Z',
      governance: { status: 'approved', contract: { kind: 'external', poNumber: 'PO-1', paymentMethod: 'TT', paymentNote: 'TT', preShipmentPercent: 0, incoterm: 'EXW', deliveryPlace: 'SH', confirmationFileIds: [] } },
    } as any);
    state.orderLines.push({ id: 'l-1', orderId: 'ord-1', name: 'Twill', style: 'TW-1', img: 'clay', qty: 100, unit: '米', price: 100 } as any);
    state.fulfillment.purchases.push({
      id: 'po-mask', code: 'CG-MASK', orderId: 'ord-1', lineId: 'l-1', supplierId: 'sup-1', supplier: 'Mill Alpha',
      requesterId: 'u-1', state: 'approved', currency: 'CNY', unit: '米', quantity: 100, price: 0, priceMasked: true,
      received: 0, kind: 'material', domain: 'fabric',
    } as any);
    mocks.workspace.state = state;

    await act(async () => {
      root.render(
        <MistRoot>
          <ToastProvider>
            <OrderActualCostPanel
              state={state}
              asOf="2026-10-20"
              canWrite={false}
              busy={false}
              profitHidden={false}
              initialOrderId="ord-1"
              run={mocks.workspace.run}
            />
          </ToastProvider>
        </MistRoot>,
      );
    });
    expect(host.textContent).toContain('采购成本：已隐藏');
    expect(host.textContent).not.toContain('内部加成率：已隐藏');
    const detail = document.body.querySelector('[data-order-cost-detail="ord-1"]')!;
    expect(detail.textContent).toContain('采购成本：已隐藏');
    expect(detail.textContent).not.toContain('内部加成率');
  });

  it('AQ1-16: OrderSourceDialog resets kind/picked/q when workspace scope changes', async () => {
    const state = makeState();
    state.market.products.push({
      id: 'prod-1', sku: 'SKU-1', name: 'Wool Fabric', category: 'fabric', status: 'active', unit: '米',
      specification: '300g', fileIds: [], note: '', createdAt: '2026-10-01T00:00:00Z', updatedAt: '2026-10-01T00:00:00Z',
    } as any);
    mocks.workspace.state = state;

    const renderDlg = () => act(async () => {
      root.render(
        <MistRoot>
          <ToastProvider>
            <OrderSourceDialog open type="fabric" canWrite onClose={() => {}} />
          </ToastProvider>
        </MistRoot>,
      );
    });

    await renderDlg();
    const productChoice = [...document.body.querySelectorAll<HTMLButtonElement>('button')].find(b => b.textContent?.includes('从产品档案复购'))!;
    await act(async () => { fireEvent.click(productChoice); });
    expect(document.body.querySelector('[role="radiogroup"]')).toBeTruthy();

    // Switching workspace scope resets kind back to source selection list
    mocks.workspace.workspace = { id: 'ws-aq1-b', revision: 1, name: 'Other Co', access: { hidden: [] } };
    await renderDlg();
    expect(document.body.querySelector('[role="radiogroup"]')).toBeNull();
    expect(document.body.textContent).toContain('从产品档案复购');
  });
});
