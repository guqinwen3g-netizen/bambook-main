// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MistRoot, ToastProvider } from '../../../../components/mist';
import { Nav, type NavCtx } from '../nav';
import * as authRuntime from '../runtime/auth';
import * as workspaceRuntime from '../runtime/workspace';
import { InvoicePage } from './modules/InvoicePage';
import { ShipmentDepartureDialog } from './modules/ShipmentDepartureDialog';
import { SettingsPage } from './SettingsPage';
import { QuotationWorkbench } from './modules/QuotationsPage';
import { UiAgentExecutor } from '../runtime/uiAgentExecutor';
import { ttsService } from '../../../../services/ttsService';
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
  ttsService.stop();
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

function makeBaseState() {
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
      id: 'rel-out',
      name: '跨组客户B',
      category: 'Customer',
      customerId: 'c-out',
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
      hold: { reason: '合规审查暂缓交易', at: '2026-10-02T00:00:00.000Z', actor: 'Admin' },
      contacts: [],
      createdAt: '2026-10-01T00:00:00.000Z',
      updatedAt: '2026-10-02T00:00:00.000Z',
      fileIds: [],
      note: '',
    },
  ];
  const fulfillment = createFulfillmentState();
  return {
    settings: {
      workspaceName: 'Bambook 模拟公司',
      notifications: { approvals: true, deadlines: true, handoffs: true },
      companyProfile: { legalName: 'Bambook Co., Ltd.', defaultCurrency: 'USD' },
    },
    members: [{ userId: 'u-1', name: 'Sales A' }],
    customers: [
      { id: 'c-own', code: 'CUS-001', name: '自有客户A', country: 'US', city: 'NYC', industry: 'Apparel', owner: 'Sales A', ownerId: 'u-1', grade: 'A', currency: 'USD', terms: 'T/T 30', incoterm: 'FOB', categories: '成衣', creditLimit: 50000, since: '2026-01-01' },
      { id: 'c-out', code: 'CUS-002', name: '跨组客户B', country: 'GB', city: 'LDN', industry: 'Apparel', owner: 'Sales B', ownerId: 'u-2', grade: 'A', currency: 'USD', terms: 'T/T 30', incoterm: 'FOB', categories: '成衣', creditLimit: 50000, since: '2026-01-01' },
      { id: 'c-held', code: 'CUS-003', name: '冻结客户C', country: 'DE', city: 'BER', industry: 'Apparel', owner: 'Sales A', ownerId: 'u-1', grade: 'A', currency: 'USD', terms: 'T/T 30', incoterm: 'FOB', categories: '成衣', creditLimit: 50000, since: '2026-01-01' },
    ],
    contacts: [],
    orders: [],
    orderLines: [],
    devs: [],
    versions: [],
    rounds: [],
    drafts: [],
    fabrics: [],
    invoices: [],
    receipts: [],
    partialReceipts: [],
    allocations: [],
    productions: [],
    tasks: [],
    events: [],
    notifications: [],
    files: [],
    crm: { followUps: [], opportunities: [] },
    market,
    fulfillment,
    platform: { boms: [], claims: [], claimGoods: [], credits: [], risks: [], fabricCostMaterials: [], fabricCostStandards: [], fabricCostSnapshots: [] },
    payables: { bills: [], payments: [], settlements: [], advances: [] },
    bankAccounts: [],
    periodCloses: [],
    fxRevaluations: [],
    orderCosts: { expenses: [] },
    orderFunding: { assignments: [] },
    sampleRequests: [],
  } as any;
}

describe('Wave BU1 — Finance/Invoice/Shipment/Settings/Quotation 409 self-healing & customer scope, UiAgentExecutor chained/stay guard, and ttsService graph cleanup', () => {
  it('BU1-02: InvoicePage blocks collection registration on out-of-scope customers and self-heals openRevision on 409 conflict', async () => {
    const state = makeBaseState();
    state.invoices = [
      {
        id: 'inv-out',
        code: 'INV-OUT-001',
        orderId: '',
        order: 'OPENING',
        customer: '跨组客户B',
        customerId: 'c-out',
        due: '2026-10-20',
        amount: 1200,
        open: 1200,
        currency: 'USD',
        financeStatus: 'confirmed',
      },
      {
        id: 'inv-pending',
        code: 'INV-PEND-001',
        orderId: '',
        order: 'SMP-001',
        customer: '自有客户A',
        customerId: 'c-own',
        due: '2026-10-25',
        amount: 500,
        open: 0,
        currency: 'USD',
        financeStatus: 'pending',
        sampleRequestId: 'sr-1',
      },
    ];
    let liveRev = 10;
    const runCalls: Array<{ cmd: any; opts: any }> = [];
    const runMock = vi.fn(async (cmd: any, opts?: any) => {
      runCalls.push({ cmd, opts });
      if (runCalls.length === 1) {
        liveRev = 14;
        throw Object.assign(new Error('数据已被其他成员更新'), { status: 409, code: 'REVISION_CONFLICT' });
      }
      return { revision: 15, result: {} };
    });

    vi.spyOn(authRuntime, 'useMistSession').mockReturnValue({
      sessionKey: 'sess-1',
      user: { id: 'u-1', name: 'Sales A' },
      hasPermission: () => true,
      canAccessView: () => true,
    } as any);
    vi.spyOn(workspaceRuntime, 'useMistWorkspace').mockReturnValue({
      state,
      loading: false,
      saving: false,
      error: '',
      pending: null,
      pendingCreate: null,
      workspace: { id: 'ws-1', revision: 10, access: { role: 'member', manageableCustomerIds: ['c-own'] } },
      getLiveRevision: () => liveRev,
      run: runMock,
      refresh: vi.fn(),
    } as any);

    // 1. Out-of-scope invoice disables "登记催收"
    mountNode(
      <MistRoot>
        <ToastProvider>
          <Nav.Provider value={makeNavValue({ view: 'invoices', id: 'inv-out' })}>
            <InvoicePage />
          </Nav.Provider>
        </ToastProvider>
      </MistRoot>,
    );
    const collectBtn = Array.from(document.querySelectorAll('button')).find(b => b.textContent?.includes('登记催收'));
    expect(collectBtn).toBeTruthy();
    expect(collectBtn!.disabled).toBe(true);
    expect(collectBtn!.getAttribute('title') || '').toContain('可维护范围');

    // 2. Pending invoice confirm dialog self-heals on 409 REVISION_CONFLICT
    act(() => {
      root!.render(
        <MistRoot>
          <ToastProvider>
            <Nav.Provider value={makeNavValue({ view: 'invoices', id: 'inv-pending' })}>
              <InvoicePage />
            </Nav.Provider>
          </ToastProvider>
        </MistRoot>,
      );
    });
    const openConfirmBtn = Array.from(document.querySelectorAll('button')).find(b => b.textContent?.trim() === '确认应收');
    expect(openConfirmBtn).toBeTruthy();
    act(() => {
      openConfirmBtn!.click();
    });
    const dialogConfirmBtn = Array.from(document.querySelectorAll('[role="dialog"] button')).find(b => b.textContent?.trim() === '确认应收') as HTMLButtonElement | undefined;
    expect(dialogConfirmBtn).toBeTruthy();
    await act(async () => {
      dialogConfirmBtn!.click();
    });
    expect(runCalls[0]?.opts).toEqual({ expectedRevision: 10 });

    await act(async () => {
      dialogConfirmBtn!.click();
    });
    expect(runCalls[1]?.opts).toEqual({ expectedRevision: 14 });
  });

  it('BU1-05: ShipmentDepartureDialog reads getLiveRevision and self-heals openedRevisionRef on 409 conflict', async () => {
    const state = makeBaseState();
    const shipment = {
      id: 'shp-1',
      code: 'SHP-2026-001',
      state: 'booked',
      mode: 'sea',
      tradeScope: 'export',
      lines: [],
      fileIds: [],
    } as any;
    state.fulfillment.shipments = [shipment];

    let liveRev = 20;
    const runCalls: Array<{ cmd: any; opts: any }> = [];
    const runMock = vi.fn(async (cmd: any, opts?: any) => {
      runCalls.push({ cmd, opts });
      if (runCalls.length === 1) {
        liveRev = 25;
        throw Object.assign(new Error('并发冲突'), { statusCode: 409, code: 'REVISION_CONFLICT' });
      }
      return { revision: 26, result: {} };
    });

    vi.spyOn(authRuntime, 'useOptionalMistSession').mockReturnValue({
      hasPermission: () => true,
    } as any);
    vi.spyOn(workspaceRuntime, 'useMistWorkspace').mockReturnValue({
      state,
      saving: false,
      pending: null,
      pendingCreate: null,
      workspace: { id: 'ws-1', revision: 20 },
      getLiveRevision: () => liveRev,
      run: runMock,
      uploadFile: vi.fn(),
    } as any);

    const onClose = vi.fn();
    mountNode(
      <MistRoot>
        <ToastProvider>
          <ShipmentDepartureDialog shipment={shipment} onClose={onClose} />
        </ToastProvider>
      </MistRoot>,
    );

    const evidenceArea = document.querySelector('textarea') as HTMLTextAreaElement;
    expect(evidenceArea).toBeTruthy();
    act(() => {
      const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set;
      setter?.call(evidenceArea, '已装船提单 BL-8899');
      evidenceArea.dispatchEvent(new Event('input', { bubbles: true }));
      evidenceArea.dispatchEvent(new Event('change', { bubbles: true }));
    });

    const submitBtn = document.querySelector('[data-ai-guide="shipment-departure.submit"]') as HTMLButtonElement;
    expect(submitBtn).toBeTruthy();
    await act(async () => {
      submitBtn.click();
    });
    expect(runCalls[0]?.opts).toEqual({ expectedRevision: 20 });
    expect(onClose).not.toHaveBeenCalled();

    await act(async () => {
      submitBtn.click();
    });
    expect(runCalls[1]?.opts).toEqual({ expectedRevision: 25 });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('BU1-07: SettingsPage breaks dirty workspaceName 409 deadlock when background workspaceName is unchanged', async () => {
    const state = makeBaseState();
    let liveRev = 30;
    const runCalls: Array<{ cmd: any; opts: any }> = [];
    const runMock = vi.fn(async (cmd: any, opts?: any) => {
      runCalls.push({ cmd, opts });
      if (runCalls.length === 1) {
        liveRev = 33; // Another module mutated workspace, settings.workspaceName stayed 'Bambook 模拟公司'
        throw Object.assign(new Error('版本已推进'), { status: 409, code: 'REVISION_CONFLICT' });
      }
      return { revision: 34, result: {} };
    });

    vi.spyOn(authRuntime, 'useMistSession').mockReturnValue({
      sessionKey: 'sess-1',
      localMode: true,
      user: { id: 'u-1', name: 'Owner', platformCompany: false },
      hasPermission: () => true,
      canAccessView: () => true,
    } as any);
    vi.spyOn(workspaceRuntime, 'useMistWorkspace').mockReturnValue({
      state,
      loading: false,
      saving: false,
      error: '',
      pending: null,
      pendingCreate: null,
      workspace: { id: 'ws-1', revision: 30, access: { role: 'owner', canManageCompany: true } },
      getLiveRevision: () => liveRev,
      run: runMock,
      refresh: vi.fn(),
    } as any);

    mountNode(
      <MistRoot>
        <ToastProvider>
          <Nav.Provider value={makeNavValue({ view: 'settings', section: 'profile' })}>
            <SettingsPage />
          </Nav.Provider>
        </ToastProvider>
      </MistRoot>,
    );

    const nameInput = document.querySelector('input[aria-label="公司显示名称"]') as HTMLInputElement;
    expect(nameInput).toBeTruthy();
    act(() => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
      setter?.call(nameInput, 'Bambook 模拟纺织服饰');
      nameInput.dispatchEvent(new Event('input', { bubbles: true }));
      nameInput.dispatchEvent(new Event('change', { bubbles: true }));
    });

    await act(async () => {
      nameInput.dispatchEvent(new FocusEvent('blur', { bubbles: true }));
      nameInput.blur();
    });
    // Trigger blur handler via React focusout
    if (runCalls.length === 0) {
      await act(async () => {
        nameInput.focus();
        nameInput.blur();
      });
    }
    expect(runCalls[0]?.opts).toEqual({ expectedRevision: 30 });

    await act(async () => {
      nameInput.focus();
      nameInput.blur();
    });
    expect(runCalls[1]?.opts).toEqual({ expectedRevision: 33 });
  });

  it('BU1-08: QuotationsPage blocks write/convert on out-of-scope customers and blocks submit-approval/accept on held customers', () => {
    const state = makeBaseState();
    state.market.products = [
      { id: 'p-1', sku: 'SKU-01', name: '精纺羊毛西服', category: 'garment', status: 'active', unit: '件', cost: '100', currency: 'USD', season: 'AW26', supplierId: '', supplierCode: '', composition: '', specification: '', color: '', createdAt: '2026-10-01T00:00:00.000Z', updatedAt: '2026-10-01T00:00:00.000Z', fileIds: [], note: '' },
    ];
    state.market.quotations = [
      {
        id: 'q-out',
        code: 'QT-2026-001',
        customerId: 'c-out',
        currency: 'USD',
        season: 'AW26',
        validUntil: '2027-12-31',
        deliveryTerms: 'FOB Shanghai',
        paymentTerms: 'T/T 30',
        status: 'Accepted',
        lines: [{ id: 'ql-1', productId: 'p-1', style: 'SKU-01', name: '精纺羊毛西服', specification: '', qty: '100', unit: '件', cost: '80', price: '120', amount: '12000' }],
        total: '12000.00',
        deliveryEvidence: 'email',
        responseEvidence: 'po',
        approval: { id: 'ap-1', status: 'approved', requesterId: 'u-2', requesterName: 'Sales B', submittedAt: '2026-10-02T00:00:00.000Z', details: [] },
        approvalHistory: [],
        requiresApproval: false,
        costingSnapshots: [],
        feedback: [],
        convertedOrderId: null,
        createdAt: '2026-10-01T00:00:00.000Z',
        updatedAt: '2026-10-02T00:00:00.000Z',
        fileIds: [],
        note: '',
      },
      {
        id: 'q-held',
        code: 'QT-2026-002',
        customerId: 'c-held',
        currency: 'USD',
        season: 'AW26',
        validUntil: '2027-12-31',
        deliveryTerms: 'FOB Shanghai',
        paymentTerms: 'T/T 30',
        status: 'Draft',
        lines: [{ id: 'ql-2', productId: 'p-1', style: 'SKU-01', name: '精纺羊毛西服', specification: '', qty: '100', unit: '件', cost: '100', price: '90', amount: '9000' }],
        total: '9000.00',
        deliveryEvidence: '',
        responseEvidence: '',
        approval: null,
        approvalHistory: [],
        requiresApproval: true,
        costingSnapshots: [],
        feedback: [],
        convertedOrderId: null,
        createdAt: '2026-10-01T00:00:00.000Z',
        updatedAt: '2026-10-02T00:00:00.000Z',
        fileIds: [],
        note: '',
      },
    ] as any;

    vi.spyOn(authRuntime, 'useMistSession').mockReturnValue({
      sessionKey: 'sess-1',
      user: { id: 'u-1', name: 'Sales A' },
      hasPermission: () => true,
      canAccessView: () => true,
    } as any);
    const wsMock: any = {
      state,
      loading: false,
      saving: false,
      error: '',
      pending: null,
      pendingCreate: null,
      workspace: { id: 'ws-1', revision: 12, access: { role: 'member', manageableCustomerIds: ['c-own', 'c-held'] } },
      getLiveRevision: () => 12,
      run: vi.fn(),
      refresh: vi.fn(),
      uploadFile: vi.fn(),
      downloadFile: vi.fn(),
      fileUrl: () => '',
    };
    vi.spyOn(workspaceRuntime, 'useMistWorkspace').mockImplementation(() => wsMock);

    mountNode(
      <MistRoot>
        <ToastProvider>
          <Nav.Provider value={makeNavValue({ view: 'quotations', id: 'q-out', detail: 'full' } as any)}>
            <QuotationWorkbench onCreate={vi.fn()} onEdit={vi.fn()} onRevise={vi.fn()} attachments={() => null} history={() => null} />
          </Nav.Provider>
        </ToastProvider>
      </MistRoot>,
    );

    const convertBtn = document.querySelector('[data-ai-guide="quotations.convert"]') as HTMLButtonElement;
    expect(convertBtn).toBeTruthy();
    expect(convertBtn.disabled).toBe(true);
    expect(convertBtn.getAttribute('title') || '').toContain('可维护范围');

    // Team collaboration view unlocks q-out write/convert
    wsMock.workspace = {
      id: 'ws-1',
      revision: 12,
      access: { role: 'member', manageableCustomerIds: ['c-own', 'c-held'], teamViews: { 'team-1': [{ kind: 'quotation', id: 'q-out' }] } },
    };
    act(() => {
      root!.render(
        <MistRoot>
          <ToastProvider>
            <Nav.Provider value={makeNavValue({ view: 'quotations', id: 'q-out', detail: 'full' } as any)}>
              <QuotationWorkbench onCreate={vi.fn()} onEdit={vi.fn()} onRevise={vi.fn()} attachments={() => null} history={() => null} />
            </Nav.Provider>
          </ToastProvider>
        </MistRoot>,
      );
    });
    const unlockedConvertBtn = document.querySelector('[data-ai-guide="quotations.convert"]') as HTMLButtonElement;
    expect(unlockedConvertBtn.disabled).toBe(false);

    act(() => {
      root!.render(
        <MistRoot>
          <ToastProvider>
            <Nav.Provider value={makeNavValue({ view: 'quotations', id: 'q-held', detail: 'full' } as any)}>
              <QuotationWorkbench onCreate={vi.fn()} onEdit={vi.fn()} onRevise={vi.fn()} attachments={() => null} history={() => null} />
            </Nav.Provider>
          </ToastProvider>
        </MistRoot>,
      );
    });
    const submitApprovalBtn = document.querySelector('[data-ai-guide="quotations.submit-approval"]') as HTMLButtonElement;
    expect(submitApprovalBtn).toBeTruthy();
    expect(submitApprovalBtn.disabled).toBe(true);
    expect(submitApprovalBtn.getAttribute('title') || '').toContain('暂缓');
  });

  it('BU1-09 & BU1-10: UiAgentExecutor halts batch when mid-batch navigation stays on old page & loops chained unsaved dialogs; ttsService disconnects DSP graph nodes & cancels browser fallback timer on stop()', async () => {
    // 1. UiAgentExecutor mid-batch navigation blocked by unsaved dialog where user clicks confirm_gate without leaving page
    window.history.replaceState({}, '', '/?view=products');
    const unsavedModal = document.createElement('div');
    unsavedModal.setAttribute('role', 'dialog');
    unsavedModal.setAttribute('aria-label', '有未保存的更改');
    Object.defineProperty(unsavedModal, 'getBoundingClientRect', {
      value: () => ({ left: 10, top: 10, width: 320, height: 180, right: 330, bottom: 190 }),
    });
    const stayBtn = document.createElement('button');
    stayBtn.textContent = '继续编辑';
    const discardBtn = document.createElement('button');
    discardBtn.textContent = '放弃更改';
    Object.defineProperty(discardBtn, 'getBoundingClientRect', {
      value: () => ({ left: 20, top: 120, width: 96, height: 32, right: 116, bottom: 152 }),
    });
    unsavedModal.append(stayBtn, discardBtn);

    const wrongPageTarget = document.createElement('button');
    wrongPageTarget.dataset.aiGuide = 'orders.create';
    const wrongPageClicked = vi.fn();
    wrongPageTarget.addEventListener('click', wrongPageClicked);
    Object.defineProperty(wrongPageTarget, 'getBoundingClientRect', {
      value: () => ({ left: 40, top: 40, width: 100, height: 32, right: 140, bottom: 72 }),
    });
    document.body.append(wrongPageTarget);

    const states: string[] = [];
    let executorRef: UiAgentExecutor | null = null;
    await new Promise<void>(resolve => {
      const executor = new UiAgentExecutor({
        stepDelayMs: 0,
        onNavigate: () => {
          // Simulate unsaved guard intercepting navigation and popping dialog while URL remains ?view=products
          document.body.append(unsavedModal);
        },
        onStateChange: st => {
          states.push(st.status);
          if (st.status === 'waiting_confirm') {
            queueMicrotask(() => executorRef?.advanceFromConfirmGate());
          }
          if (st.status === 'taken_over' || st.status === 'completed' || st.status === 'error' || st.status === 'cancelled') {
            resolve();
          }
        },
      });
      executorRef = executor;
      executor.start(
        [
          { target: 'nav.orders', title: '前往订单', tip: '切页', action: 'navigate', view: 'orders' },
          { target: 'orders.create', title: '新建订单', tip: '点击', action: 'click' },
        ],
        { allowAutoDiscardUnsaved: false },
      );
    });

    expect(wrongPageClicked).not.toHaveBeenCalled();
    expect(states.at(-1)).toBe('taken_over');
    unsavedModal.remove();
    wrongPageTarget.remove();

    // 2. ttsService Web Audio DSP graph disconnect & speakBrowser fallback timer cancellation
    const gainDisconnect = vi.fn();
    const compressorDisconnect = vi.fn();
    const sourceDisconnect = vi.fn();
    let capturedSource: any = null;
    const mockCtx: any = {
      currentTime: 0,
      destination: {},
      state: 'running',
      createBufferSource: () => {
        capturedSource = {
          buffer: null,
          onended: null,
          connect: vi.fn(),
          start: vi.fn(),
          stop: vi.fn(),
          disconnect: sourceDisconnect,
        };
        return capturedSource;
      },
      createGain: () => ({
        gain: { setValueAtTime: vi.fn(), exponentialRampToValueAtTime: vi.fn() },
        connect: vi.fn(),
        disconnect: gainDisconnect,
      }),
      createDynamicsCompressor: () => ({
        threshold: { setValueAtTime: vi.fn() },
        knee: { setValueAtTime: vi.fn() },
        ratio: { setValueAtTime: vi.fn() },
        attack: { setValueAtTime: vi.fn() },
        release: { setValueAtTime: vi.fn() },
        connect: vi.fn(),
        disconnect: compressorDisconnect,
      }),
    };
    const fakeBuffer: any = { duration: 0.5, numberOfChannels: 1, length: 8000, sampleRate: 16000 };
    ttsService._scheduleAudioBuffer(fakeBuffer, mockCtx, true);
    expect(capturedSource).toBeTruthy();
    ttsService.stop();
    expect(sourceDisconnect).toHaveBeenCalledTimes(1);
    expect(gainDisconnect).toHaveBeenCalledTimes(1);
    expect(compressorDisconnect).toHaveBeenCalledTimes(1);

    // speakBrowser stop() cancels pending 500ms fallback timer without speaking later
    vi.useFakeTimers();
    const speakSpy = vi.fn();
    const origSpeech = window.speechSynthesis;
    Object.defineProperty(window, 'speechSynthesis', {
      configurable: true,
      value: {
        cancel: vi.fn(),
        getVoices: () => [],
        speak: speakSpy,
        speaking: false,
        onvoiceschanged: null,
      },
    });
    try {
      const browserPromise = ttsService.speakBrowser('你好');
      ttsService.stop();
      await browserPromise;
      vi.advanceTimersByTime(600);
      expect(speakSpy).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
      Object.defineProperty(window, 'speechSynthesis', { configurable: true, value: origSpeech });
    }
  });
});
