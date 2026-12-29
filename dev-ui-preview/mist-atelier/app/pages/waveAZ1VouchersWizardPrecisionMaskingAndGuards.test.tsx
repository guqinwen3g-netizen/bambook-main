// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getAllByRole, getByLabelText, getByRole, queryByRole } from '@testing-library/dom';
import { MistRoot, ToastProvider } from '../../../../components/mist';
import { createMistState, type MistState } from '../../../../server/src/shared/mistWorkspace';
import { Nav } from '../nav';
import { resetMistAuthRecheckCooldownForTest } from '../runtime/authRecheck';
import { GENERATED_EXPORT_EVENT, type GeneratedExportRequest } from '../runtime/exportRequests';
import { MistWorkspaceScope } from '../runtime/workspace';
import { __resetMarketQuotesCacheForTest, useMarketQuotes } from '../runtime/marketQuotes';
import { reviewSignatureImage, type MistReview, type MistReviewQueue } from '../runtime/reviews';
import { __resetTtsAuthRecheckCooldownForTest, ttsService } from '../../../../services/ttsService';

const mocks = vi.hoisted(() => ({
  state: null as MistState | null,
  workspace: {
    id: 'ws-az1',
    name: 'Test Workspace',
    ownerId: 'u-owner',
    revision: 5,
    access: { role: 'owner', canManageMembers: true, hidden: [] },
  } as any,
  loading: false,
  saving: false,
  error: '',
  pending: null as any,
  pendingCreate: null as any,
  run: vi.fn(async () => ({ revision: 6 })),
  refresh: vi.fn(async () => {}),
  session: {
    sessionKey: 'sess-az1',
    localMode: false,
    status: 'authenticated',
    user: { id: 'u-1', displayName: 'Finance User', platformCompany: { companyId: 'comp-1' } as any },
    hasPermission: vi.fn((_p: string) => true),
    canAccessView: vi.fn((_v: string) => true),
    hasRole: vi.fn((..._r: string[]) => false),
  } as any,
  reviews: null as MistReviewQueue | null,
  xlsx: vi.fn(),
  csv: vi.fn(),
  orderCsv: vi.fn(),
  platformAdminApi: {
    companySettings: vi.fn(),
    saveCompanySettings: vi.fn(),
  },
  organizationApi: {
    profile: vi.fn(),
    employmentEvents: vi.fn(),
    recordEvent: vi.fn(),
    saveProfile: vi.fn(),
  },
  route: { view: 'payment-vouchers', id: undefined, section: undefined } as any,
  go: vi.fn(),
}));

// Use real MistWorkspaceScope so PlatformCompanySettingsPage's nested scope overrides cleanly
vi.mock('../runtime/workspace', async () => {
  const actual = await vi.importActual<typeof import('../runtime/workspace')>('../runtime/workspace');
  return actual;
});

vi.mock('../runtime/auth', async () => {
  const actual = await vi.importActual<typeof import('../runtime/auth')>('../runtime/auth');
  return {
    ...actual,
    useMistSession: () => mocks.session,
    useOptionalMistSession: () => mocks.session,
  };
});

vi.mock('../runtime/reviews', async () => {
  const actual = await vi.importActual<typeof import('../runtime/reviews')>('../runtime/reviews');
  return {
    ...actual,
    useOptionalMistReviews: () => mocks.reviews,
  };
});

vi.mock('./modules/ModuleWorkbench', async () => {
  const actual = await vi.importActual<typeof import('./modules/ModuleWorkbench')>('./modules/ModuleWorkbench');
  return {
    ...actual,
    downloadModuleXlsx: (...args: unknown[]) => mocks.xlsx(...args),
    downloadModuleCsv: (...args: unknown[]) => mocks.csv(...args),
  };
});

vi.mock('../runtime/platformAdmin', () => ({
  platformAdminApi: mocks.platformAdminApi,
}));

vi.mock('../runtime/organization', async () => {
  const actual = await vi.importActual<typeof import('../runtime/organization')>('../runtime/organization');
  return {
    ...actual,
    organizationApi: mocks.organizationApi,
  };
});

import { useMistWorkspace } from '../runtime/workspace';
vi.mock('./SettingsPage', () => ({
  SettingsPage: () => {
    const ws = useMistWorkspace();
    return <div data-settings-probe data-loading={String(ws.loading)} data-rev={String(ws.workspace?.revision ?? '')} data-name={String(ws.workspace?.name ?? '')}>
      <button type="button" onClick={() => void ws.refresh()}>manual-refresh</button>
      <button type="button" onClick={() => void ws.run({ type: 'settings.update', payload: { workspaceName: 'Saved Co' } } as any)}>save-settings</button>
    </div>;
  },
}));

import { FinanceLedgers } from './FinanceLedgers';
import { PlatformCompanySettingsPage } from './PlatformCompanySettingsPage';
import { SettlementDetail, SettlementConfirmDialog } from './FinanceSettlements';
import { invoiceFinancialFacts } from './modules/InvoicePage';
import { InlineReviewBar } from './InlineReviewBar';
import { CompanyProfileSection } from './CompanyProfileSection';
import { EmployeeFile } from './modules/EmployeeFile';
import { OrderListPage } from './OrderListPage';
import { PlatformReportsPage } from './modules/PlatformReports';
import { HomePage } from './HomePage';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;

function baseState(): MistState {
  const s = createMistState({ actorName: 'Finance User', actorId: 'u-1', now: '2026-10-15T08:00:00.000Z', id: () => 'id-1' }, 'empty');
  s.settings.businessClock = { mode: 'fixed', at: '2026-10-15T08:00:00.000Z', timezone: 'Asia/Shanghai' };
  return s;
}

function wrap(node: React.ReactNode) {
  const wsValue: any = {
    state: mocks.state,
    workspace: mocks.workspace,
    workspaces: mocks.workspace ? [mocks.workspace] : [],
    loading: mocks.loading,
    saving: mocks.saving,
    error: mocks.error,
    pending: mocks.pending,
    pendingCreate: mocks.pendingCreate,
    commandRecovery: null,
    run: mocks.run,
    refresh: mocks.refresh,
    dismissError: vi.fn(),
    selectWorkspace: vi.fn(),
    createWorkspace: vi.fn(),
  };
  return (
    <MistRoot>
      <ToastProvider>
        <MistWorkspaceScope value={wsValue}>
          <Nav.Provider value={{ route: mocks.route, go: mocks.go, theme: 'light', toggleTheme: vi.fn(), openPalette: vi.fn(), openAI: vi.fn() }}>
            {node}
          </Nav.Provider>
        </MistWorkspaceScope>
      </ToastProvider>
    </MistRoot>
  );
}

beforeEach(() => {
  resetMistAuthRecheckCooldownForTest();
  __resetMarketQuotesCacheForTest();
  __resetTtsAuthRecheckCooldownForTest();
  mocks.state = baseState();
  mocks.workspace = {
    id: 'ws-az1',
    name: 'Test Workspace',
    ownerId: 'u-owner',
    revision: 5,
    access: { role: 'owner', canManageMembers: true, hidden: [] },
  };
  mocks.loading = false;
  mocks.saving = false;
  mocks.error = '';
  mocks.pending = null;
  mocks.pendingCreate = null;
  mocks.run.mockReset().mockResolvedValue({ revision: 6 });
  mocks.refresh.mockReset().mockResolvedValue(undefined);
  mocks.xlsx.mockReset();
  mocks.csv.mockReset();
  mocks.platformAdminApi.companySettings.mockReset();
  mocks.platformAdminApi.saveCompanySettings.mockReset();
  mocks.organizationApi.profile.mockReset().mockResolvedValue(null);
  mocks.organizationApi.employmentEvents.mockReset().mockResolvedValue({ events: [] });
  mocks.organizationApi.recordEvent.mockReset().mockResolvedValue({ jobChanged: false, accountDisabled: false, leftTeams: false });
  mocks.organizationApi.saveProfile.mockReset().mockResolvedValue({ profile: { userId: 'emp-1', hireDate: '2026-10-01' } });
  mocks.session = {
    sessionKey: 'sess-az1',
    localMode: false,
    status: 'authenticated',
    user: { id: 'u-1', displayName: 'Finance User', platformCompany: { companyId: 'comp-1' } },
    hasPermission: vi.fn(() => true),
    canAccessView: vi.fn(() => true),
    hasRole: vi.fn(() => false),
  };
  mocks.reviews = null;
  mocks.route = { view: 'payment-vouchers', id: undefined, section: undefined };
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('Wave AZ1 Frontend Deep Hardening', () => {
  it('AZ1-01: FinanceLedgers blocks voucher export and hides balanced pill when tax_base is missing or records are taxMasked', () => {
    const s = baseState();
    s.payables = {
      ...(s.payables || {}),
      bills: [
        {
          id: 'b-1', code: 'AP-001', supplierId: 'sup-1', supplier: 'Mill A',
          invoiceNo: 'INV-1', invoiceDate: '2026-09-10', due: '2026-10-10',
          currency: 'CNY', amount: 1130, taxAmount: 0, taxMasked: true, state: 'open',
          lines: [], fileIds: [], note: '', createdAt: '2026-09-10T00:00:00Z', actor: 'Finance',
        } as any,
        {
          id: 'b-2', code: 'AP-002', supplierId: 'sup-1', supplier: 'Mill A',
          invoiceNo: 'INV-2', invoiceDate: '2026-09-12', due: '2026-10-12',
          currency: 'CNY', amount: 500, taxAmount: 0, taxMasked: false, state: 'open',
          lines: [], fileIds: [], note: '', createdAt: '2026-09-12T00:00:00Z', actor: 'Finance',
        } as any,
      ],
      payments: [], settlements: [], requests: [], plans: [], deductions: [],
    } as any;
    mocks.state = s;
    mocks.route = { view: 'payment-vouchers', id: 'vouchers' };

    act(() => root.render(wrap(<FinanceLedgers />)));
    const monthInput = getByLabelText(host, '凭证月份') as HTMLInputElement;
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(monthInput, '2026-09');
      monthInput.dispatchEvent(new Event('input', { bubbles: true }));
    });
    const exportBtn = getByRole(host, 'button', { name: '导出凭证 Excel' }) as HTMLButtonElement;
    expect(exportBtn.disabled).toBe(true);
    expect(host.querySelector('[data-voucher-tax-masked]')).toBeTruthy();
    expect(host.querySelector('[data-voucher-summary]')?.textContent).toContain('部分可见');
    expect(host.querySelector('[data-voucher-summary]')?.textContent).not.toContain('借贷平衡');

    // Clear taxMasked on bill, strip sensitive:tax_base permission -> still blocked!
    s.payables!.bills[0].taxMasked = false;
    mocks.session.hasPermission = vi.fn((p: string) => p !== 'sensitive:tax_base');
    act(() => root.render(wrap(<FinanceLedgers />)));
    expect((getByRole(host, 'button', { name: '导出凭证 Excel' }) as HTMLButtonElement).disabled).toBe(true);
    expect(host.querySelector('[data-voucher-tax-masked]')).toBeTruthy();

    // Restore sensitive:tax_base -> export enabled and balanced pill shown
    mocks.session.hasPermission = vi.fn(() => true);
    act(() => root.render(wrap(<FinanceLedgers />)));
    expect((getByRole(host, 'button', { name: '导出凭证 Excel' }) as HTMLButtonElement).disabled).toBe(false);
    expect(host.querySelector('[data-voucher-tax-masked]')).toBeNull();
    expect(host.querySelector('[data-voucher-summary]')?.textContent).toContain('借贷平衡');
  });

  it('AZ1-03: PlatformCompanySettingsPage exits loading without companyId and drops stale manual refresh after save', async () => {
    mocks.session.user.platformCompany = undefined;
    await act(async () => { root.render(wrap(<PlatformCompanySettingsPage />)); });
    expect(host.querySelector('[data-settings-probe]')?.getAttribute('data-loading')).toBe('false');

    // With companyId: slow manual refresh must not overwrite newer saved revision
    mocks.session.user.platformCompany = { companyId: 'comp-1' };
    let resolveSlowRefresh!: (val: any) => void;
    let callCount = 0;
    mocks.platformAdminApi.companySettings.mockImplementation(() => {
      callCount += 1;
      if (callCount === 1) {
        return Promise.resolve({ snapshot: { companyId: 'comp-1', revision: 1, settings: { workspaceName: 'Init Co' }, events: [] } });
      }
      return new Promise(resolve => { resolveSlowRefresh = resolve; });
    });
    mocks.platformAdminApi.saveCompanySettings.mockResolvedValue({
      receipt: { requestId: 'any', revision: 2 },
      snapshot: { companyId: 'comp-1', revision: 2, settings: { workspaceName: 'Saved Co' }, events: [] },
    });
    mocks.platformAdminApi.saveCompanySettings.mockImplementation(async (_cid: string, input: any) => ({
      receipt: { requestId: input.requestId, revision: input.expectedRevision + 1 },
      snapshot: { companyId: 'comp-1', revision: input.expectedRevision + 1, settings: { workspaceName: 'Saved Co' }, events: [] },
    }));

    await act(async () => { root.render(wrap(<PlatformCompanySettingsPage />)); });
    expect(host.querySelector('[data-settings-probe]')?.getAttribute('data-rev')).toBe('1');

    // Start slow manual refresh
    await act(async () => { getByRole(host, 'button', { name: 'manual-refresh' }).click(); });
    // Save finishes while manual refresh is still in flight
    await act(async () => { getByRole(host, 'button', { name: 'save-settings' }).click(); });
    expect(host.querySelector('[data-settings-probe]')?.getAttribute('data-rev')).toBe('2');
    expect(host.querySelector('[data-settings-probe]')?.getAttribute('data-name')).toBe('Saved Co');

    // Slow manual refresh resolves with stale rev 1 -> MUST be ignored
    await act(async () => {
      resolveSlowRefresh({ snapshot: { companyId: 'comp-1', revision: 1, settings: { workspaceName: 'Stale Co' }, events: [] } });
      await Promise.resolve();
    });
    expect(host.querySelector('[data-settings-probe]')?.getAttribute('data-rev')).toBe('2');
    expect(host.querySelector('[data-settings-probe]')?.getAttribute('data-name')).toBe('Saved Co');
  });

  it('AZ1-04: reviewSignatureImage triggers auth recheck on 401 and enforces 30s timeout', async () => {
    const recheckSpy = vi.fn();
    window.addEventListener('bambook:mist:auth-recheck', recheckSpy);
    const row = { id: 'r1', workspaceId: 'ws-1', workspaceName: 'Co', revision: 1, canDecide: true, signatureFileId: 'sig-1' } as MistReview;

    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce({ ok: false, status: 401 } as Response);
    expect(await reviewSignatureImage(row)).toBeNull();
    expect(recheckSpy).toHaveBeenCalledTimes(1);

    vi.useFakeTimers();
    vi.spyOn(globalThis, 'fetch').mockImplementationOnce(() => new Promise<Response>(() => {}));
    const pending = reviewSignatureImage(row);
    const settled = pending.then(() => 'ok', (err: any) => err);
    await vi.advanceTimersByTimeAsync(30_050);
    const err = await settled;
    expect(err).toMatchObject({ code: 'TIMEOUT' });
    window.removeEventListener('bambook:mist:auth-recheck', recheckSpy);
  });

  it('AZ1-05 & AZ1-07: FinanceSettlements masks price when purchase.priceMasked is true and avoids float drift on held bills', () => {
    const s = baseState();
    s.fulfillment.purchases.push({
      id: 'po-1', code: 'PO-001', supplierId: 'sup-1', supplier: 'Mill A',
      currency: 'USD', quantity: 100, unit: 'm', price: 0, priceMasked: true, state: 'confirmed',
    } as any);
    s.payables = {
      ...(s.payables || {}),
      bills: [{
        id: 'b-held', code: 'AP-HELD', supplierId: 'sup-1', supplier: 'Mill A',
        invoiceNo: 'INV-H1', invoiceDate: '2026-10-10', due: '2026-11-10',
        currency: 'USD', amount: 0.3, taxAmount: 0, state: 'open',
        lines: [
          { purchaseId: 'po-1', awaitingSettlement: true, amount: 0.1 },
          { purchaseId: 'po-1', awaitingSettlement: true, amount: 0.2 },
        ],
        fileIds: [], note: '', createdAt: '2026-10-10T00:00:00Z', actor: 'Finance',
      } as any],
      payments: [], settlements: [], requests: [], plans: [], deductions: [],
    } as any;
    const st: any = {
      id: 'st-1', code: 'ST-001', purchaseId: 'po-1', purchaseCode: 'PO-001',
      supplierId: 'sup-1', supplier: 'Mill A', currency: 'USD',
      quantity: 10, unit: 'm', price: 12.34, amount: 123.4,
      state: 'confirmed', submittedBy: 'Sales', submittedAt: '2026-10-10T00:00:00Z',
      submitterId: 'u-other', receiptIds: [], disputes: [],
      suggested: 0, available: 0, net: 123.4, invoiced: 0, uninvoiced: 123.4,
    };
    mocks.state = s;

    act(() => root.render(wrap(
      <>
        <SettlementDetail
          settlement={st} state={s} me="u-1" busy={false}
          canSettle={false} canConfirm={false} canBill={false}
          onConfirm={vi.fn()} onReason={vi.fn()} onBill={vi.fn()} onLinkBill={vi.fn()}
        />
        <SettlementConfirmDialog
          settlement={{ ...st, state: 'pending' }} busy={false} canConfirm={true}
          failure="" onClose={vi.fn()} execute={vi.fn()} onDone={vi.fn()}
        />
      </>,
    )));

    expect(host.textContent).not.toContain('12.34');
    expect(document.body.textContent).not.toContain('12.34');
    expect(host.textContent).toContain('已隐藏');
    expect(host.querySelector('[data-settlement-held-bill="b-held"]')?.textContent).toContain('0.30 USD');
  });

  it('AZ1-06: EmployeeFile stops serial Onboard -> Regularize -> saveProfile immediately if target person switches mid-flight', async () => {
    mocks.session.user.platformCompany = undefined;
    let resolveOnboard!: () => void;
    mocks.organizationApi.recordEvent.mockImplementationOnce(() => new Promise(resolve => { resolveOnboard = () => resolve({ jobChanged: false, accountDisabled: false, leftTeams: false }); }));
    const personA: any = { id: 'emp-a', displayName: 'Alice', roleIds: ['sales'], departmentId: 'd1' };
    const personB: any = { id: 'emp-b', displayName: 'Bob', roleIds: ['sales'], departmentId: 'd1' };

    await act(async () => { root.render(wrap(<EmployeeFile person={personA} departments={[]} roles={[]} canManage={true} canAssignJobs={false} />)); });
    await act(async () => { getByRole(host, 'button', { name: '建立员工档案' }).click(); });

    const hireInput = getByLabelText(document.body, /^入职日期/) as HTMLInputElement;
    const regInput = getByLabelText(document.body, /^转正日期/) as HTMLInputElement;
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(hireInput, '2026-01-01');
      hireInput.dispatchEvent(new Event('input', { bubbles: true }));
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(regInput, '2026-04-01');
      regInput.dispatchEvent(new Event('input', { bubbles: true }));
    });

    await act(async () => { getByRole(document.body, 'button', { name: '保存' }).click(); });
    expect(mocks.organizationApi.recordEvent).toHaveBeenCalledTimes(1);

    // Switch person to B before Onboard resolves
    await act(async () => { root.render(wrap(<EmployeeFile person={personB} departments={[]} roles={[]} canManage={true} canAssignJobs={false} />)); });
    await act(async () => { resolveOnboard(); await Promise.resolve(); await Promise.resolve(); });

    // Must NOT proceed to Regularize or saveProfile for stale person A
    expect(mocks.organizationApi.recordEvent).toHaveBeenCalledTimes(1);
    expect(mocks.organizationApi.saveProfile).not.toHaveBeenCalled();
  });

  it('AZ1-07: invoiceFinancialFacts computes exact integer cents without IEEE-754 drift', () => {
    const s = baseState();
    s.allocations = [
      { id: 'a1', invoiceId: 'inv-1', amount: 0.1, currency: 'USD' } as any,
      { id: 'a2', invoiceId: 'inv-1', amount: 0.2, currency: 'USD' } as any,
    ];
    s.invoices = [{ id: 'inv-1', code: 'INV-1', currency: 'USD', amount: 1.005, open: 0.71, bankCharges: [] } as any];
    const facts = invoiceFinancialFacts(s, { ...s.invoices[0], draft: false, state: 'open' } as any);
    expect(facts.cash).toBe(0.3);
    expect(facts.unexplained).toBe(0);
  });

  it('AZ1-10: InlineReviewBar guards unsaved typed note and ignores late decide resolution after unmount', async () => {
    let resolveDecide!: (ok: boolean) => void;
    const onDecided = vi.fn();
    const task: MistReview = {
      id: 'order:r1', kind: 'order', entityId: 'ord-1', title: 'SO-1 主单审批',
      requesterId: 'u-other', reviewerIds: ['u-1'], status: 'pending',
      submittedAt: '2026-10-15T00:00:00Z', requiredPermission: 'orders:write',
      target: { view: 'orders/detail', id: 'ord-1' }, details: [],
      signatureRequired: false, workspaceId: 'ws-az1', workspaceName: 'Test Workspace',
      revision: 5, canDecide: true,
    };
    mocks.reviews = {
      rows: [task], loaded: true, readError: '', error: '', busy: false, intent: null,
      refresh: vi.fn(), clearError: vi.fn(),
      decide: vi.fn(() => new Promise<boolean>(r => { resolveDecide = r; })),
      escalate: vi.fn(), recover: vi.fn(), download: vi.fn(),
    };

    act(() => root.render(wrap(<InlineReviewBar entityId="ord-1" kinds={['order']} onDecided={onDecided} />)));
    await act(async () => { getByRole(host, 'button', { name: '退回' }).click(); });
    const dialog = getByRole(document.body, 'dialog', { name: '退回审批' });
    const textarea = getByLabelText(dialog, '退回理由') as HTMLTextAreaElement;
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(textarea, '价格需要核对');
      textarea.dispatchEvent(new Event('input', { bubbles: true }));
    });
    // Closing dirty dialog prompts unsaved guard instead of silently dropping note
    await act(async () => { getByRole(dialog, 'button', { name: '取消' }).click(); });
    expect(getByRole(document.body, 'dialog', { name: '离开此页面？' })).toBeTruthy();
    await act(async () => { getByRole(document.body, 'button', { name: '继续编辑' }).click(); });
    expect(queryByRole(document.body, 'dialog', { name: '退回审批' })).toBeTruthy();

    // Submit, then unmount before decide resolves -> onDecided must NOT fire
    await act(async () => { getByRole(dialog, 'button', { name: '确认退回' }).click(); });
    act(() => root.unmount());
    await act(async () => { resolveDecide(true); await Promise.resolve(); });
    expect(onDecided).not.toHaveBeenCalled();
    // Recreate root for afterEach cleanup
    root = createRoot(host);
  });

  it('AZ1-11: CompanyJoinCode and useMarketQuotes trigger auth recheck on HTTP 401', async () => {
    const recheckSpy = vi.fn();
    window.addEventListener('bambook:mist:auth-recheck', recheckSpy);
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue({ ok: false, status: 401 } as Response);

    await act(async () => { root.render(wrap(<CompanyProfileSection />)); await Promise.resolve(); });
    expect(recheckSpy).toHaveBeenCalledTimes(1);

    resetMistAuthRecheckCooldownForTest();
    function QuoteProbe() { useMarketQuotes(); return null; }
    await act(async () => { root.render(wrap(<QuoteProbe />)); await Promise.resolve(); });
    expect(recheckSpy).toHaveBeenCalledTimes(2);
    expect(fetchSpy).toHaveBeenCalled();
    window.removeEventListener('bambook:mist:auth-recheck', recheckSpy);
  });

  it('AZ1-13: ttsService fails fast on non-recoverable 401/403 without retrying 3 times and triggers auth recheck on same-origin 401', async () => {
    const recheckSpy = vi.fn();
    window.addEventListener('bambook:mist:auth-recheck', recheckSpy);
    const prevUrl = ttsService.customBaseUrl;
    ttsService.customBaseUrl = '/api/tts/speak';
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue({
      ok: false,
      status: 401,
      statusText: 'Unauthorized',
    } as Response);
    vi.spyOn(ttsService, '_initAudioContext').mockReturnValue({ decodeAudioData: vi.fn() } as any);

    const ctrl = new AbortController();
    await expect(ttsService._fetchTtsAudioWithRetry('测试语音', 1, ctrl.signal)).rejects.toMatchObject({ status: 401 });
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(recheckSpy).toHaveBeenCalledTimes(1);

    ttsService.customBaseUrl = prevUrl;
    window.removeEventListener('bambook:mist:auth-recheck', recheckSpy);
  });

  it('AZ1-08: HomePage task status dialog locks controls while saving and guards dirty dismiss', async () => {
    const s = baseState();
    s.tasks.push({
      id: 't-1', kind: 'personal', title: '核对样衣进度', due: '2026-10-16',
      assigneeIds: ['u-1'], done: false, target: { view: 'cockpit' },
    } as any);
    mocks.state = s;
    mocks.route = { view: 'cockpit' };

    act(() => root.render(wrap(<HomePage />)));
    await act(async () => { getByRole(host, 'button', { name: '管理任务' }).click(); });
    const dialog = getByRole(document.body, 'dialog', { name: '任务状态' });
    const toggle = getByRole(dialog, 'switch', { name: '已完成' });
    await act(async () => { toggle.click(); });
    // Closing after toggling triggers unsaved guard
    const closeBtns = getAllByRole(dialog, 'button', { name: '关闭' });
    await act(async () => { closeBtns[closeBtns.length - 1].click(); });
    expect(getByRole(document.body, 'dialog', { name: '离开此页面？' })).toBeTruthy();
    await act(async () => { getByRole(document.body, 'button', { name: '继续编辑' }).click(); });

    // When saving=true, fieldset & footer close button are disabled
    mocks.saving = true;
    act(() => root.render(wrap(<HomePage />)));
    const lockedDialog = getByRole(document.body, 'dialog', { name: '任务状态' });
    expect(lockedDialog.querySelector('fieldset.mist-form-lock')?.hasAttribute('disabled')).toBe(true);
    const lockedCloseBtns = getAllByRole(lockedDialog, 'button', { name: '关闭' });
    expect((lockedCloseBtns[lockedCloseBtns.length - 1] as HTMLButtonElement).disabled).toBe(true);
  });

  it('AZ1-12: OrderListPage exports sortedRows and masks internalUnpriced orders; PlatformReports exports sorted rows', async () => {
    const s = baseState();
    s.orders.push(
      {
        id: 'o-b', code: 'SO-B', customerId: 'c-1', customer: 'Beta Co', type: 'garment',
        season: 'AW26', currency: 'USD', amount: 2000, qty: 100, due: '2026-12-01',
        owner: 'Sales', ownerId: 'u-1', state: '生产中', tone: 'accent', progress: 20,
        createdAt: '2026-10-10T00:00:00Z', governance: { status: 'approved', contract: { kind: 'external' } },
      } as any,
      {
        id: 'o-a', code: 'SO-A', customerId: 'c-2', customer: 'Alpha Co', type: 'garment',
        season: 'AW26', currency: 'CNY', amount: 0, qty: 50, due: '2026-11-01',
        owner: 'Sales', ownerId: 'u-1', state: '生产中', tone: 'accent', progress: 10,
        createdAt: '2026-10-11T00:00:00Z', governance: { status: 'approved', contract: { kind: 'internal', internalSupply: true } },
      } as any,
      {
        id: 'o-c', code: 'SO-C', customerId: 'c-3', customer: 'Alpha External', type: 'garment',
        season: 'AW26', currency: 'USD', amount: 1000, qty: 40, due: '2026-11-15',
        owner: 'Sales', ownerId: 'u-1', state: '生产中', tone: 'accent', progress: 15,
        createdAt: '2026-10-12T00:00:00Z', governance: { status: 'approved', contract: { kind: 'external' } },
      } as any,
    );
    mocks.state = s;
    mocks.route = { view: 'orders' };

    let capturedBlob: Blob | null = null;
    const createObjectUrl = vi.spyOn(URL, 'createObjectURL').mockImplementation((b: any) => { capturedBlob = b; return 'blob:mock'; });
    const revokeObjectUrl = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
    const clickSpy = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    let capturedRequest: GeneratedExportRequest | null = null;
    const onExport = (e: Event) => {
      e.preventDefault();
      capturedRequest = (e as CustomEvent<GeneratedExportRequest>).detail;
    };
    document.addEventListener(GENERATED_EXPORT_EVENT, onExport);

    try {
      act(() => root.render(wrap(<OrderListPage />)));
      // Click column header "订单" inside the table to sort ascending (SO-A before SO-B)
      const orderTable = getByRole(host, 'table', { name: '订单' });
      const orderSortBtn = getByRole(orderTable, 'columnheader', { name: '订单' });
      await act(async () => { orderSortBtn.click(); });
      await act(async () => { getByRole(host, 'button', { name: '导出' }).click(); });
      expect(capturedRequest).toBeTruthy();
      capturedRequest!.run();
      expect(capturedBlob).toBeTruthy();
      const csvText = await capturedBlob!.text();
      const lines = csvText.trim().split('\n');
      expect(lines[1]).toContain('SO-A');
      expect(lines[1]).toContain('内部供给');
      expect(lines[2]).toContain('SO-B');

      // PlatformReports sales tab sorted export
      mocks.route = { view: 'reports', section: 'sales' };
      act(() => root.render(wrap(<PlatformReportsPage />)));
      const salesTable = getByRole(host, 'table', { name: '客户销售额' });
      const customerSortBtn = getByRole(salesTable, 'columnheader', { name: '客户' });
      await act(async () => { customerSortBtn.click(); });
      await act(async () => { getByRole(host, 'button', { name: '导出 CSV' }).click(); });
      expect(mocks.csv).toHaveBeenCalledTimes(1);
      const exportedRows = mocks.csv.mock.calls[0][2] as any[][];
      expect(exportedRows.map(r => r[0])).toEqual(['Alpha External', 'Beta Co']);
    } finally {
      document.removeEventListener(GENERATED_EXPORT_EVENT, onExport);
      createObjectUrl.mockRestore();
      revokeObjectUrl.mockRestore();
      clickSpy.mockRestore();
    }
  });
});
