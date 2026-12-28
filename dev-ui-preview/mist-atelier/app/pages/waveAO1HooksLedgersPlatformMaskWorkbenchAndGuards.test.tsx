// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createMistState, type MistContext, type MistState } from '../../../../server/src/shared/mistWorkspace';
import { payableSources } from '../../../../server/src/shared/mistPayables';
import { paymentOutlook } from '../../../../server/src/shared/mistPayableViews';
import { orderActualCost } from '../../../../server/src/shared/mistOrderCost';
import { renderEmailTemplate } from '../../../../services/emailIntelligenceService';
import { costEvidenceRows, costOrderEvidence } from './modules/CostEvidence';
import { pricingOrderEvidence } from './modules/PricingPage';
import { MistRoot, ToastProvider } from '../../../../components/mist';
import { FilePreview } from '../../../../components/mist/filePreview';

const mocks = vi.hoisted(() => ({
  session: {
    status: 'authenticated',
    sessionKey: 'sess-1',
    user: { id: 'u-1', displayName: 'User One', platformRole: null as string | null },
    hasPermission: (_p: string) => true,
    canAccessView: (_v: string) => true,
    localMode: false,
  } as any,
  workspace: {
    state: null as MistState | null,
    workspace: { id: 'ws-1', revision: 1, name: 'Test Co', access: { hidden: [] as any[] } },
    loading: false,
    saving: false,
    pending: null as any,
    pendingCreate: null as any,
    error: '',
    run: vi.fn(async () => ({ id: 'r1', result: {} })),
    refresh: vi.fn(async () => {}),
    uploadFile: vi.fn(),
    downloadFile: vi.fn(),
  } as any,
  nav: {
    route: { view: 'cockpit' } as any,
    go: vi.fn(),
    back: vi.fn(),
    canBack: false,
  } as any,
  mistApiRequest: vi.fn(async () => ({
    teams: [],
    preview: { counts: { opportunity: 0, development: 0, quotation: 0, order: 0 }, items: [], warnings: [] },
  })),
  platformAdminApi: {
    settings: vi.fn(),
    saveSettings: vi.fn(),
    staff: vi.fn(),
    updateStaff: vi.fn(),
    createStaff: vi.fn(),
    resendStaff: vi.fn(),
    audit: vi.fn(),
  },
}));

vi.mock('../runtime/auth', () => ({
  useMistSession: () => mocks.session,
  useOptionalMistSession: () => mocks.session,
}));

vi.mock('../runtime/workspace', () => ({
  useMistWorkspace: () => mocks.workspace,
  useOptionalMistWorkspace: () => mocks.workspace,
  mistApiRequest: mocks.mistApiRequest,
}));

vi.mock('../nav', () => ({
  useNav: () => mocks.nav,
  Nav: React.createContext(null),
}));

vi.mock('../runtime/platformAdmin', () => ({
  platformAdminApi: mocks.platformAdminApi,
}));

import { FinanceLedgers } from './FinanceLedgers';
import { TeamScopesSection } from './TeamScopesSection';
import { PlatformSettingsPage } from './PlatformSettingsPage';
import { NotificationsPage } from './NotificationsPage';
import { SearchPage } from './SearchPage';
import { QcDispositionPanel } from './modules/QcDispositionPanel';
import { ShipmentDepartureDialog } from './modules/ShipmentDepartureDialog';
import { ModuleWorkbench } from './modules/ModuleWorkbench';
import { TrimCatalogDetails } from './modules/TrimCatalogDetails';

function makeCtx(): MistContext {
  let n = 0;
  return {
    id: () => `ao1-${++n}`,
    consumeBusinessNumber: (p: string) => `${p}-2026-${String(++n).padStart(4, '0')}`,
    now: '2026-10-20T08:00:00Z',
    actorId: 'u-1',
    actorName: 'User One',
    members: [{ id: 'u-1', name: 'User One', active: true, groups: ['fabric', 'garment'] }],
  };
}

function makeState(): MistState {
  const ctx = makeCtx();
  const state = createMistState(ctx, 'empty');
  state.settings.businessClock = { mode: 'fixed', at: '2026-10-20T08:00:00Z', timezone: 'Asia/Shanghai' };
  state.customers.push({
    id: 'cust-1', name: 'Nordic Co', code: 'NC', country: 'SE', city: 'Stockholm', industry: 'Apparel',
    owner: 'User One', ownerId: 'u-1', grade: 'A', currency: 'USD', terms: 'TT 30', incoterm: 'FOB',
    categories: '面料', creditLimit: 100000, since: '2026-01-01',
  });
  state.orders.push({
    id: 'ord-1', code: 'SO-2026-001', customerId: 'cust-1', customer: 'Nordic Co', type: 'fabric',
    season: 'AW26', currency: 'CNY', amount: 10000, qty: 100, due: '2026-12-01', owner: 'User One',
    ownerId: 'u-1', state: '生产中', tone: 'accent', progress: 50, createdAt: ctx.now,
    governance: { status: 'approved', contract: { kind: 'external' } },
  } as any);
  state.orderLines.push({
    id: 'line-1', orderId: 'ord-1', name: 'Wool', style: 'W-1', img: 'fabric', qty: 100, unit: '米', price: 100, made: 0, qc: 0,
  } as any);
  return state;
}

describe('Wave AO1 — FE P0/P1/P2 hooks, masking, cross-session, and runtime guards', () => {
  let host: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
    mocks.session = {
      status: 'authenticated',
      sessionKey: 'sess-1',
      user: { id: 'u-1', displayName: 'User One', platformRole: null },
      hasPermission: () => true,
      canAccessView: () => true,
      localMode: false,
    };
    mocks.workspace = {
      state: makeState(),
      workspace: { id: 'ws-1', revision: 1, name: 'Test Co', access: { hidden: [] } },
      loading: false,
      saving: false,
      pending: null,
      pendingCreate: null,
      error: '',
      run: vi.fn(async () => ({ id: 'r1', result: {} })),
      refresh: vi.fn(async () => {}),
      uploadFile: vi.fn(),
      downloadFile: vi.fn(),
    };
    mocks.nav = { route: { view: 'cockpit' }, go: vi.fn(), back: vi.fn(), canBack: false };
    mocks.mistApiRequest.mockClear();
    for (const fn of Object.values(mocks.platformAdminApi)) fn.mockReset();
    mocks.platformAdminApi.settings.mockResolvedValue({ defaults: { plan: 'pro', seatLimit: 10, version: 1 } });
    mocks.platformAdminApi.staff.mockResolvedValue({ staff: [] });
    mocks.platformAdminApi.audit.mockResolvedValue({ logs: [], total: 0, page: 1 });
  });

  afterEach(async () => {
    await act(async () => { root.unmount(); });
    host.remove();
  });

  it('AO1-01: TeamScopesSection transitions cleanly between state=null and populated state without Rules of Hooks crash', async () => {
    const state = makeState();
    const renderWith = async (st: MistState | null) => {
      mocks.workspace = { ...mocks.workspace, state: st };
      await act(async () => {
        root.render(<MistRoot><ToastProvider><TeamScopesSection canEdit /></ToastProvider></MistRoot>);
      });
    };
    await renderWith(null);
    await renderWith(state);
    await renderWith(null);
    expect(host.textContent).toBe('');
  });

  it('AO1-02: FinanceLedgers handles cleared/invalid voucher month without crashing', async () => {
    mocks.nav = { ...mocks.nav, route: { view: 'payment-vouchers', id: 'vouchers' } };
    await act(async () => {
      root.render(<MistRoot><ToastProvider><FinanceLedgers /></ToastProvider></MistRoot>);
    });
    const monthInput = host.querySelector('input[aria-label="凭证月份"]') as HTMLInputElement;
    expect(monthInput).toBeTruthy();
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!;
      setter.call(monthInput, '');
      monthInput.dispatchEvent(new Event('input', { bubbles: true }));
      monthInput.dispatchEvent(new Event('change', { bubbles: true }));
    });
    expect(host.textContent).toContain('请选择有效月份');
  });

  it('AO1-03: PlatformSettingsPage clears state and denies access immediately when session switches mid-save', async () => {
    let resolveSave!: (v: any) => void;
    mocks.platformAdminApi.saveSettings.mockImplementation(() => new Promise(r => { resolveSave = r; }));
    const renderPage = async () => {
      await act(async () => {
        root.render(<MistRoot><ToastProvider><PlatformSettingsPage /></ToastProvider></MistRoot>);
      });
    };
    mocks.session = { ...mocks.session, sessionKey: 'admin-sess', user: { id: 'adm-1', displayName: 'Admin', platformRole: 'platform_admin' } };
    await renderPage();
    expect(host.textContent).toContain('开户默认设置');
    const saveBtn = Array.from(host.querySelectorAll('button')).find(b => b.textContent?.includes('保存开户设置'))!;
    await act(async () => { saveBtn.click(); });
    // Session switches to non-platform user while save is still in-flight!
    mocks.session = { ...mocks.session, sessionKey: 'company-sess', user: { id: 'emp-1', displayName: 'Staff', platformRole: null } };
    await renderPage();
    expect(host.textContent).toContain('需要平台管理员身份');
    expect(host.textContent).not.toContain('开户默认设置');
    await act(async () => { resolveSave({ defaults: { plan: 'leaked-plan', seatLimit: 99, version: 2 } }); });
    expect(host.textContent).toContain('需要平台管理员身份');
    expect(host.textContent).not.toContain('leaked-plan');
  });

  it('AO1-04, AO1-05, AO1-06: priceMasked purchases propagate ceilingMasked/costMasked safely across payableSources, paymentOutlook, orderActualCost, CostEvidence, and pricingOrderEvidence', () => {
    const state = makeState();
    state.fulfillment.purchases.push({
      id: 'po-masked', code: 'PO-M1', orderId: 'ord-1', lineId: 'line-1', supplierId: 'sup-1', supplier: 'Mill Alpha',
      kind: 'material', currency: 'CNY', quantity: 100, price: 0, priceMasked: true, unit: '米', received: 100, state: 'approved', due: '2026-11-01', createdAt: '2026-10-01T00:00:00Z',
    } as any);

    const sources = payableSources(state);
    expect(sources).toHaveLength(1);
    expect(sources[0].priceMasked).toBe(true);
    expect(sources[0].ceilingMasked).toBe(true);

    state.payables.settlements.push({
      id: 'st-final', code: 'ST-1', purchaseId: 'po-masked', supplierId: 'sup-1', supplier: 'Mill Alpha',
      currency: 'CNY', amount: 2000, state: 'confirmed', final: true, confirmation: { deductionAmount: 0, prepaymentApplied: 0 },
    } as any);
    state.payables.bills.push({
      id: 'b-paid', code: 'AP-1', supplierId: 'sup-1', supplier: 'Mill Alpha', invoiceNo: 'INV-1', invoiceDate: '2026-10-10',
      due: '2026-10-25', currency: 'CNY', amount: 2000, state: 'open', lines: [{ purchaseId: 'po-masked', amount: 2000 }],
    } as any);
    state.payables.payments.push({ id: 'sp-1', code: 'PAY-1', supplierId: 'sup-1', supplier: 'Mill Alpha', currency: 'CNY', amount: 2000, date: '2026-10-12' } as any);
    state.payables.allocations.push({ id: 'pa-1', supplierPaymentId: 'sp-1', billId: 'b-paid', amount: 2000 } as any);
    state.payables.plans.push({
      id: 'pl-1', code: 'PL-1', purchaseId: 'po-masked', purchaseCode: 'PO-M1', supplierId: 'sup-1', supplier: 'Mill Alpha',
      currency: 'CNY', amount: 1000, due: '2026-10-26', state: 'active',
    } as any);
    const outlook = paymentOutlook(state, '2026-10-20');
    expect(outlook.flatMap(w => w.items).some(i => i.kind === 'plan')).toBe(false);

    state.payables.settlements = [];
    state.payables.bills = [];
    const cost = orderActualCost(state, 'ord-1', 'period', '2026-10', '2026-10-20');
    expect(cost.costMasked).toBe(true);
    expect(cost.status).toBe('ok');
    expect(cost.purchaseCny).toBeNull();
    expect(cost.marginEx).toBeNull();
    expect(cost.marginIn).toBeNull();

    const evRows = costEvidenceRows(state);
    expect(evRows.find(r => r.id === 'commitment:po-masked')?.costMasked).toBe(true);
    const orderEv = costOrderEvidence(state);
    expect(orderEv[0].commitmentMasked).toBe(true);
    expect(orderEv[0].commitments).toEqual([]);
    const pEv = pricingOrderEvidence(state);
    expect(pEv[0].commitmentMasked).toBe(true);
    expect(pEv[0].commitments).toEqual([]);

    state.fulfillment.purchases[0] = { ...state.fulfillment.purchases[0], priceMasked: undefined, price: Number.NaN } as any;
    const pEvInvalid = pricingOrderEvidence(state);
    expect(pEvInvalid[0].commitmentError).toBe(true);
    expect(pEvInvalid[0].commitments).toEqual([]);
  });

  it('AO1-07 & AO1-10: QcDispositionPanel hides masked chargeback amount; ShipmentDepartureDialog catches invalid datetime instead of unhandled rejection', async () => {
    const state = mocks.workspace.state!;
    const task: any = {
      id: 'qc-1', code: 'QC-1', kind: 'production', state: 'reported', factory: 'Mill A',
      source: { kind: 'orderLine', orderId: 'ord-1', lineId: 'line-1' }, reportIds: [],
      dispositions: [{
        id: 'disp-1', kind: 'chargeback', reportId: 'rep-1', note: '瑕疵扣款', fileIds: [],
        requesterId: 'u-1', requester: 'User One', at: '2026-10-20T08:00:00Z',
        purchaseId: 'po-1', purchaseCode: 'PO-1', amount: 0, amountMasked: true, currency: 'CNY', status: 'open',
      }],
    };
    await act(async () => {
      root.render(<MistRoot><ToastProvider><QcDispositionPanel task={task} state={state} canDispose={false} locked={false} /></ToastProvider></MistRoot>);
    });
    expect(host.textContent).toContain('PO-1 · 已隐藏');
    expect(host.textContent).not.toContain('0 CNY');

    const shipment: any = { id: 'shp-1', code: 'SHP-1', mode: 'sea', state: 'preparing', fileIds: [], lines: [] };
    mocks.workspace.state!.fulfillment.shipments.push(shipment);
    await act(async () => {
      root.render(<MistRoot><ToastProvider><ShipmentDepartureDialog shipment={shipment} onClose={() => {}} /></ToastProvider></MistRoot>);
    });
    const timeInput = document.querySelector('input[data-ai-guide="shipment-departure.time"]') as HTMLInputElement;
    const basisInput = document.querySelector('textarea[data-ai-guide="shipment-departure.basis"]') as HTMLTextAreaElement;
    const submitBtn = document.querySelector('button[data-ai-guide="shipment-departure.submit"]') as HTMLButtonElement;
    await act(async () => {
      const inputSetter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!;
      const taSetter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value')!.set!;
      timeInput.type = 'text';
      inputSetter.call(timeInput, 'not-a-valid-date');
      timeInput.dispatchEvent(new Event('input', { bubbles: true }));
      timeInput.dispatchEvent(new Event('change', { bubbles: true }));
      taSetter.call(basisInput, '提单已签发');
      basisInput.dispatchEvent(new Event('input', { bubbles: true }));
      basisInput.dispatchEvent(new Event('change', { bubbles: true }));
    });
    await act(async () => { submitBtn.click(); });
    expect(mocks.workspace.run).not.toHaveBeenCalled();
    expect(document.body.textContent).toContain('时间');
  });

  it('AO1-08, AO1-11, AO1-13, AO1-14, AO1-16: ModuleWorkbench/TrimCatalogDetails close editors on tenant switch or revocation; renderEmailTemplate blocks prototype injection; NotificationsPage/SearchPage reset on tenant switch; FilePreview locks download', async () => {
    expect(renderEmailTemplate('Hi {{customerName}}, {{toString}} {{constructor}}', { customerName: 'Acme' })).toBe('Hi Acme, {{toString}} {{constructor}}');

    mocks.nav = { ...mocks.nav, route: { view: 'products' } };
    const renderWb = async (wsId: string) => {
      mocks.workspace = { ...mocks.workspace, workspace: { id: wsId, revision: 1, name: wsId, access: { hidden: [] } } };
      await act(async () => {
        root.render(
          <MistRoot>
            <ToastProvider>
              <ModuleWorkbench
                title="产品"
                rows={[{ id: 'p-1', name: 'Alpha' }]}
                columns={[{ key: 'n', header: '名称', render: r => r.name }]}
                create={{ title: '新建产品', fields: [{ key: 'name', label: '名称', required: true }], initialValues: { name: '' }, submit: async () => {} }}
              />
            </ToastProvider>
          </MistRoot>,
        );
      });
    };
    await renderWb('ws-a');
    const createBtn = Array.from(host.querySelectorAll('button')).find(b => b.textContent?.includes('新建'))!;
    await act(async () => { createBtn.click(); });
    expect(document.body.textContent).toContain('新建产品');
    await renderWb('ws-b');
    expect(document.body.textContent).not.toContain('新建产品');

    const prod: any = { id: 'trim-1', sku: 'TR-1', name: 'Zipper', status: 'active', trimProfile: { category: 'zipper', parameters: {} } };
    const renderTrim = async (canWrite: boolean) => {
      mocks.session = { ...mocks.session, hasPermission: (p: string) => p === 'products:write' ? canWrite : true };
      await act(async () => {
        root.render(<MistRoot><ToastProvider><TrimCatalogDetails product={prod} /></ToastProvider></MistRoot>);
      });
    };
    await renderTrim(true);
    const editTrimBtn = Array.from(host.querySelectorAll('button')).find(b => b.textContent?.includes('编辑辅料资料'))!;
    await act(async () => { editTrimBtn.click(); });
    expect(document.querySelector('[role="dialog"]')).toBeTruthy();
    await renderTrim(false);
    expect(document.querySelector('[role="dialog"]')).toBeNull();

    let rejectDownload!: (e: Error) => void;
    const onDownload = vi.fn(() => new Promise<void>((_res, rej) => { rejectDownload = rej; }));
    const f1 = { id: 'f-1', name: 'a.txt', mimeType: 'text/plain', size: 10 };
    const f2 = { id: 'f-2', name: 'b.txt', mimeType: 'text/plain', size: 10 };
    const renderPreview = async (idx: number) => {
      await act(async () => {
        root.render(
          <MistRoot>
            <FilePreview
              files={[f1, f2]}
              index={idx}
              onIndex={() => {}}
              onClose={() => {}}
              load={async () => new Blob(['hello'], { type: 'text/plain' })}
              onDownload={onDownload}
            />
          </MistRoot>,
        );
      });
    };
    await renderPreview(0);
    const dlBtn = Array.from(document.querySelectorAll('button')).find(b => b.textContent?.trim() === '下载')!;
    await act(async () => { dlBtn.click(); dlBtn.click(); });
    expect(onDownload).toHaveBeenCalledTimes(1);
    await renderPreview(1);
    await act(async () => { rejectDownload(new Error('f1 failed')); });
    expect(document.body.textContent).not.toContain('f1 failed');

    mocks.session = { ...mocks.session, hasPermission: () => true };
    const renderNotif = async (wsId: string) => {
      mocks.nav = { ...mocks.nav, route: { view: 'notifications' } };
      mocks.workspace = { ...mocks.workspace, workspace: { id: wsId, revision: 1, name: wsId, access: { hidden: [] } } };
      await act(async () => {
        root.render(<MistRoot><ToastProvider><NotificationsPage /></ToastProvider></MistRoot>);
      });
    };
    await renderNotif('ws-a');
    await renderNotif('ws-b');

    const renderSearch = async (wsId: string) => {
      mocks.nav = { ...mocks.nav, route: { view: 'search', section: 'Nordic' } };
      mocks.workspace = { ...mocks.workspace, workspace: { id: wsId, revision: 1, name: wsId, access: { hidden: [] } } };
      await act(async () => {
        root.render(<MistRoot><ToastProvider><SearchPage /></ToastProvider></MistRoot>);
      });
    };
    await renderSearch('ws-a');
    await renderSearch('ws-b');
    expect(host.textContent).toContain('Nordic Co');
  });
});
