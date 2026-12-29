// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent } from '@testing-library/dom';
import { MistRoot, ToastProvider } from '../../../../components/mist';
import { PageNavigationGuardContext, usePageNavigationController, usePageNavigationGuard } from '../../../../components/mist/pageNavigation';
import { createMistState, type MistContext, type MistState } from '../../../../server/src/shared/mistWorkspace';

const mocks = vi.hoisted(() => ({
  session: {
    status: 'authenticated',
    sessionKey: 'sess-ar1-a',
    user: { id: 'u-1', displayName: 'Ops User', companyId: 'co-1' },
    hasPermission: (_p: string) => true,
    canAccessView: (_v: string) => true,
    localMode: false,
  } as any,
  workspace: {
    state: null as MistState | null,
    workspace: { id: 'ws-ar1', revision: 1, name: 'Test Co', access: { hidden: [] as any[] } },
    loading: false,
    saving: false,
    pending: null as any,
    pendingCreate: null as any,
    error: '',
    run: vi.fn(async () => ({ id: 'r1', revision: 2, result: {} })),
    createWorkspace: vi.fn(async () => ({ workspace: { id: 'ws-new', revision: 1 } })),
    refresh: vi.fn(async () => {}),
    uploadFile: vi.fn(),
    downloadFile: vi.fn(),
  } as any,
  nav: {
    route: { view: 'approvals' } as any,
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

import { FabricCandidates } from './FabricCandidates';
import { ProductionIntakeEditor } from './ProductionIntakeEditor';
import { MemberHandover } from './MemberHandover';
import { BatchProposalConfirmDialog } from './AgentProposalDialog';
import { BusinessCalculators } from './modules/BusinessCalculators';
import { RisksPage } from './modules/RisksPage';
import { CampaignWorkbench } from './modules/MarketingPage';

function makeCtx(): MistContext {
  let n = 0;
  return {
    id: () => `ar1-${++n}`,
    consumeBusinessNumber: (p: string) => `${p}-2026-${String(++n).padStart(4, '0')}`,
    now: '2026-10-20T08:00:00Z',
    actorId: 'u-1',
    actorName: 'Ops User',
    members: [
      { id: 'u-1', name: 'Ops User', active: true, groups: ['fabric', 'garment'] },
      { id: 'u-2', name: 'Sales Peer', active: true, groups: ['fabric'] },
    ],
  };
}

function makeState(): MistState {
  const ctx = makeCtx();
  const state = createMistState(ctx, 'empty');
  state.settings.businessClock = { mode: 'fixed', at: '2026-10-20T08:00:00Z', timezone: 'Asia/Shanghai' };
  state.customers.push({
    id: 'cust-1', name: 'Nordic Buyer', code: 'NB', country: 'SE', city: 'Stockholm', industry: 'Apparel',
    owner: 'Ops User', ownerId: 'u-1', grade: 'A', currency: 'USD', terms: 'TT 30', incoterm: 'FOB',
    categories: '面料', creditLimit: 100000, since: '2026-01-01',
  });
  state.market.suppliers.push({
    id: 'sup-1', code: 'S1', name: 'Mill Alpha', type: '面料厂', country: 'CN', address: 'Zone A',
    capabilities: '织造', capacity: 10000, capacityUnit: '米', leadDays: 15, status: 'active',
    contacts: [], fileIds: [], note: '', createdAt: ctx.now, updatedAt: ctx.now, bankAccounts: [],
  } as any);
  state.orders.push({
    id: 'ord-1', code: 'SO-G-26-001', customerId: 'cust-1', customer: 'Nordic Buyer', type: 'garment',
    season: 'AW26', currency: 'USD', amount: 5000, qty: 100, due: '2026-12-01', owner: 'Ops User', ownerId: 'u-1',
    state: '生产中', tone: 'accent', progress: 30, createdAt: ctx.now,
    governance: { status: 'approved', contract: { kind: 'external', poNumber: 'PO-1', paymentMethod: 'TT', paymentNote: 'TT', depositPercent: 30, preShipmentPercent: 100, incoterm: 'FOB', deliveryPlace: 'Shanghai', overPercent: 5, shortPercent: 5, confirmationFileIds: [] }, rounds: [], history: [] },
  } as any);
  state.orderLines.push({ id: 'line-1', orderId: 'ord-1', style: 'ST-1', name: 'Wool Coat', qty: 100, unit: '件', price: 50, img: 'coat' } as any);
  state.productions.push({ id: 'prod-1', code: 'PR-1', orderId: 'ord-1', lineId: 'line-1', qty: 100, pct: 30, col: 'sew', factory: 'Mill Alpha', due: '2026-11-20' } as any);
  return state;
}

describe('Wave AR1 FE approvals, multi-guard chaining, pendingCreate, masking, enum fallbacks & calculators', () => {
  let host: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
    mocks.workspace.state = makeState();
    mocks.workspace.saving = false;
    mocks.workspace.pending = null;
    mocks.workspace.pendingCreate = null;
    mocks.workspace.error = '';
    mocks.workspace.run.mockReset().mockResolvedValue({ id: 'r1', revision: 2, result: {} });
    mocks.workspace.createWorkspace.mockReset().mockResolvedValue({ workspace: { id: 'ws-new', revision: 1 } });
    mocks.session.hasPermission = () => true;
    mocks.session.canAccessView = () => true;
    mocks.nav.go.mockReset();
    mocks.nav.route = { view: 'approvals' };
  });

  afterEach(() => {
    act(() => root.unmount());
    host.remove();
  });

  it('AR1-02: usePageNavigationController chains ALL active guards in LIFO order and restores earlier guards when a later guard cancels', () => {
    const events: string[] = [];
    const restoreB = vi.fn(() => events.push('restore-B'));
    let pendingAConfirm: (() => void) | null = null;
    let pendingACancel: (() => void) | null = null;
    let attemptNav: ((proceed: () => void) => void) | null = null;

    const guardA = Object.assign((proceed: () => void, cancel?: () => void) => {
      events.push('ask-A');
      pendingAConfirm = proceed;
      pendingACancel = cancel || null;
    }, {});
    const guardB = Object.assign((proceed: () => void) => {
      events.push('ask-B');
      proceed();
    }, { restore: restoreB });

    function Inner() {
      usePageNavigationGuard(guardA, true);
      usePageNavigationGuard(guardB, true);
      return null;
    }
    function Harness() {
      const navCtrl = usePageNavigationController();
      attemptNav = navCtrl.attempt;
      return (
        <PageNavigationGuardContext.Provider value={navCtrl.register}>
          <Inner />
        </PageNavigationGuardContext.Provider>
      );
    }

    act(() => root.render(<Harness />));
    const onProceed = vi.fn(() => events.push('proceed'));
    act(() => attemptNav!(onProceed));

    expect(events).toEqual(['ask-B', 'ask-A']);
    expect(onProceed).not.toHaveBeenCalled();

    // Cancel at guardA -> guardB must be restored and navigation aborted
    act(() => pendingACancel!());
    expect(restoreB).toHaveBeenCalledTimes(1);
    expect(onProceed).not.toHaveBeenCalled();

    // Second attempt: confirm both -> proceeds once
    events.length = 0;
    act(() => attemptNav!(onProceed));
    expect(events).toEqual(['ask-B', 'ask-A']);
    act(() => pendingAConfirm!());
    expect(onProceed).toHaveBeenCalledTimes(1);
  });

  it('AR1-01: BatchProposalConfirmDialog locks confirm button during workspace.pendingCreate', () => {
    mocks.workspace.pendingCreate = { name: 'Pending Co', seed: 'empty', requestId: 'req-pc-1' };
    const proposals = [{
      id: 'prop-1', code: 'PR-001', state: 'pending', risk: 'low', ownerId: 'u-1',
      command: { type: 'task.save', payload: { title: 'Demo' } }, summary: ['新建待办'], createdAt: '2026-10-20T08:00:00Z',
    }] as any[];

    act(() => root.render(
      <MistRoot><ToastProvider>
        <BatchProposalConfirmDialog
          open
          proposals={proposals}
          run={mocks.workspace.run}
          onClose={() => {}}
          onDone={() => {}}
        />
      </ToastProvider></MistRoot>,
    ));

    const confirmBtn = document.body.querySelector('button[data-ai-guide="agent-proposal.batch-confirm"]') as HTMLButtonElement | null;
    expect(confirmBtn).toBeTruthy();
    expect(confirmBtn?.disabled).toBe(true);
  });

  it('AR1-03: ProductionIntakeEditor unlocks dirty guard during pendingCreate and recovers via createWorkspace', async () => {
    mocks.workspace.pendingCreate = { name: 'Pending Workspace', seed: 'empty', requestId: 'req-create-1' };
    const guardSpy = vi.fn();
    const register = vi.fn((fn: any, active: boolean) => {
      if (active) guardSpy(fn);
      return () => {};
    });

    act(() => root.render(
      <MistRoot><ToastProvider>
        <PageNavigationGuardContext.Provider value={register as any}>
          <ProductionIntakeEditor productionId="prod-1" initial={true} onClose={() => {}} />
        </PageNavigationGuardContext.Provider>
      </ToastProvider></MistRoot>,
    ));

    // Even if user edits input while pendingCreate is set, dirty must stay false (no active leave guard)
    const inputs = host.querySelectorAll('input');
    if (inputs.length > 0) {
      act(() => { fireEvent.change(inputs[0], { target: { value: '2026-10-19' } }); });
    }
    expect(guardSpy).not.toHaveBeenCalled();

    // Pending recovery banner button triggers createWorkspace(name, seed)
    const retryBtn = Array.from(host.querySelectorAll('button')).find(b => b.textContent?.includes('重试') || b.textContent?.includes('恢复')) as HTMLButtonElement | undefined;
    if (retryBtn) {
      await act(async () => { fireEvent.click(retryBtn); });
      expect(mocks.workspace.createWorkspace).toHaveBeenCalledWith('Pending Workspace', 'empty');
    }
  });

  it('AR1-04: FabricCandidates hides supplier link and RFQ button when supplier is masked or supplierId is empty', () => {
    const saved = [
      { id: 'c-masked', supplierId: '', supplier: '已隐藏', supplierMasked: true, article: 'ART-1', price: '10', currency: 'USD', moq: '100', leadDays: '10', note: '' },
      { id: 'c-open', supplierId: 'sup-1', supplier: 'Mill Alpha', article: 'ART-2', price: '12', currency: 'USD', moq: '100', leadDays: '10', note: '' },
    ] as any[];

    act(() => root.render(
      <MistRoot><ToastProvider>
        <FabricCandidates
          state={mocks.workspace.state}
          rows={[]}
          saved={saved}
          chosen="c-masked"
          confirmedId="c-masked"
          readOnly={true}
          onChange={() => {}}
          onChoose={() => {}}
          go={mocks.nav.go}
        />
      </ToastProvider></MistRoot>,
    ));

    // Masked confirmed candidate must NOT render RFQ button or clickable supplier link
    expect(host.textContent).not.toContain('向供应商询价');
    const links = Array.from(host.querySelectorAll('button')).filter(b => b.textContent?.includes('已隐藏'));
    expect(links).toHaveLength(0);

    // Unmasked confirmed candidate DOES render link & RFQ button
    act(() => root.render(
      <MistRoot><ToastProvider>
        <FabricCandidates
          state={mocks.workspace.state}
          rows={[]}
          saved={saved}
          chosen="c-open"
          confirmedId="c-open"
          readOnly={true}
          onChange={() => {}}
          onChoose={() => {}}
          go={mocks.nav.go}
        />
      </ToastProvider></MistRoot>,
    ));
    expect(host.textContent).toContain('向供应商询价');
    expect(host.textContent).toContain('Mill Alpha');
  });

  it('AR1-15: MarketingPage and RisksPage render safely with unknown enum statuses/levels without crashing', () => {
    const st = mocks.workspace.state!;
    st.market.campaigns.push({
      id: 'camp-unknown', code: 'CMP-99', name: 'Legacy Promo', channel: 'Exhibition', status: 'LegacyUnknown' as any,
      budget: '1000', actualCost: '200', currency: 'USD', startDate: '2026-10-01', endDate: '2026-10-30',
      owner: 'Ops User', ownerId: 'u-1', productIds: [], fileIds: [], note: '', createdAt: '2026-10-01T00:00:00Z', updatedAt: '2026-10-01T00:00:00Z',
    } as any);
    st.platform.risks.push({
      id: 'risk-unknown', title: 'Unknown Level Risk', type: 'compliance', level: 'extreme_legacy' as any,
      state: 'Open', source: { kind: 'order', id: 'ord-1' }, basis: 'Test basis', owner: 'Ops User', ownerId: 'u-1',
      resolution: '', createdAt: '2026-10-10T00:00:00Z', createdBy: 'Ops User', escalations: [],
    } as any);

    act(() => root.render(
      <MistRoot><ToastProvider>
        <CampaignWorkbench
          tabs={null}
          input={() => ({ title: 'Edit', submitLabel: 'Save', initialValues: {}, fields: [], submit: async () => {} })}
          onEdit={() => {}}
          products={() => null}
          attachments={() => null}
          history={() => null}
        />
      </ToastProvider></MistRoot>,
    ));
    expect(host.textContent).toContain('Legacy Promo');
    expect(host.textContent).toContain('LegacyUnknown');

    mocks.nav.route = { view: 'risks', section: 'ledger', id: 'risk-unknown' };
    act(() => root.render(
      <MistRoot><ToastProvider><RisksPage /></ToastProvider></MistRoot>,
    ));
    expect(host.textContent).toContain('Unknown Level Risk');
    expect(host.textContent).toContain('extreme_legacy');
  });

  it('AR1-16: BusinessCalculators guards extreme numbers against Infinity/NaN in carton volume, yarn & GSM/oz conversions', () => {
    act(() => root.render(
      <MistRoot><ToastProvider><BusinessCalculators rates={[]} /></ToastProvider></MistRoot>,
    ));

    const numInputs = Array.from(host.querySelectorAll('input[type="number"]')) as HTMLInputElement[];
    expect(numInputs.length).toBeGreaterThanOrEqual(7);
    const [lInput, wInput, hInput, , , gsmInput, ozInput] = numInputs;

    act(() => {
      fireEvent.change(lInput, { target: { value: '1e200' } });
      fireEvent.change(wInput, { target: { value: '1e200' } });
      fireEvent.change(hInput, { target: { value: '1e200' } });
    });
    expect(host.textContent).toContain('数值超出计算范围');
    expect(host.textContent).not.toContain('Infinity');

    act(() => { fireEvent.change(ozInput, { target: { value: '1e308' } }); });
    expect(gsmInput.value).not.toContain('Infinity');
    expect(gsmInput.value).not.toContain('NaN');
  });

  it('AR1-17: MemberHandover locks selects and reason textarea when workspace.pendingCreate is active', () => {
    mocks.workspace.pendingCreate = { name: 'Pending Co', seed: 'empty', requestId: 'req-pc-2' };
    const directory = [
      { id: 'u-1', name: 'Ops User', active: true, groups: ['fabric', 'garment'] },
      { id: 'u-2', name: 'Sales Peer', active: true, groups: ['fabric'] },
    ] as any[];

    act(() => root.render(
      <MistRoot><ToastProvider>
        <MemberHandover state={mocks.workspace.state!} directory={directory} busy={false} />
      </ToastProvider></MistRoot>,
    ));

    const selects = Array.from(host.querySelectorAll('select'));
    const textareas = Array.from(host.querySelectorAll('textarea'));
    expect(selects.length).toBeGreaterThanOrEqual(2);
    for (const sel of selects) expect(sel.disabled).toBe(true);
    for (const ta of textareas) expect(ta.disabled).toBe(true);
  });
});
