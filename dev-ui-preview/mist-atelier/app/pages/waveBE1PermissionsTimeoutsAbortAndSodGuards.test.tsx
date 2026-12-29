// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MistRoot, ToastProvider } from '../../../../components/mist';
import { applyMistCommand, createMistState, type MistContext, type MistState } from '../../../../server/src/shared/mistWorkspace';
import { Nav } from '../nav';
import { resetMistAuthRecheckCooldownForTest } from '../runtime/authRecheck';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

const mocks = vi.hoisted(() => ({
  state: null as MistState | null,
  workspace: {
    id: 'ws-be1',
    name: 'BE1 Workspace',
    ownerId: 'u-owner',
    revision: 20,
    access: { role: 'member', canManageMembers: false, hidden: [] as Array<{ key: string; label: string; permissions: string[] }> },
  } as any,
  loading: false,
  saving: false,
  error: '',
  pending: null as any,
  pendingCreate: null as any,
  run: vi.fn(async () => ({ revision: 21, result: { id: 'ok-be1' } })),
  refresh: vi.fn(async () => {}),
  recover: vi.fn(async () => ({ requestId: 'req-be1', revision: 21 })),
  dismissError: vi.fn(),
  perms: new Set<string>(),
  session: {
    sessionKey: 'sess-be1',
    localMode: false,
    status: 'authenticated',
    user: { id: 'u-be1', displayName: 'BE1 User' } as any,
    hasPermission: (p: string) => mocks.perms.has(p),
    canAccessView: () => true,
    hasRole: () => false,
  } as any,
  route: { view: 'invoices', id: undefined, section: undefined, detail: undefined } as any,
  go: vi.fn(),
}));

vi.mock('../runtime/workspace', async () => {
  const actual = await vi.importActual<typeof import('../runtime/workspace')>('../runtime/workspace');
  const ctxVal = () => ({
    state: mocks.state,
    workspace: mocks.workspace,
    loading: mocks.loading,
    saving: mocks.saving,
    error: mocks.error,
    pending: mocks.pending,
    pendingCreate: mocks.pendingCreate,
    run: mocks.run,
    refresh: mocks.refresh,
    recover: mocks.recover,
    dismissError: mocks.dismissError,
    uploadFile: vi.fn(async () => ({ id: 'f-up-1', name: 'up.pdf', size: 10, mime: 'application/pdf', sha256: 'a'.repeat(64), uploadedAt: '2026-10-25T08:00:00Z', uploadedBy: 'u-be1' })),
    downloadFile: vi.fn(),
    readFile: vi.fn(),
    fileUrl: () => '',
  });
  return {
    ...actual,
    useMistWorkspace: ctxVal,
    useOptionalMistWorkspace: ctxVal,
  };
});

vi.mock('../runtime/auth', async () => {
  const actual = await vi.importActual<typeof import('../runtime/auth')>('../runtime/auth');
  return {
    ...actual,
    useMistSession: () => mocks.session,
    useOptionalMistSession: () => mocks.session,
  };
});

import { InvoicePage } from './modules/InvoicePage';
import { ProductionPage } from './ProductionPage';
import { CustomsPage } from './modules/CustomsPage';
import { ClaimCoordinationPanel } from './modules/ClaimCoordination';
import { QcDispositionPanel } from './modules/QcDispositionPanel';
import { RebateClaimBlock } from './modules/RebatePanel';
import { FabricCostCalculatorPanel } from './modules/FabricCostingPanel';

const NOW = '2026-10-25T08:00:00Z';

function makeEmptyState(): MistState {
  let n = 0;
  const ctx: MistContext = {
    id: () => `be1-${++n}`,
    consumeBusinessNumber: (p: string) => `${p}-2026-${String(++n).padStart(4, '0')}`,
    now: NOW,
    actorId: 'u-be1',
    actorName: 'BE1 User',
    members: [{ id: 'u-be1', name: 'BE1 User', active: true, groups: ['fabric', 'garment'] }],
    can: () => true,
  };
  return createMistState(ctx, 'empty');
}

function renderEl(el: React.ReactElement) {
  const host = document.createElement('div');
  document.body.appendChild(host);
  const root: Root = createRoot(host);
  act(() => {
    root.render(
      <MistRoot>
        <ToastProvider>
          <Nav.Provider value={{ route: mocks.route, go: mocks.go } as any}>
            {el}
          </Nav.Provider>
        </ToastProvider>
      </MistRoot>,
    );
  });
  return {
    host,
    unmount: () => {
      act(() => root.unmount());
      host.remove();
    },
  };
}

function setFieldValue(el: HTMLInputElement | HTMLTextAreaElement, value: string) {
  const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
  setter?.call(el, value);
  el.dispatchEvent(new Event('input', { bubbles: true }));
  el.dispatchEvent(new Event('change', { bubbles: true }));
}

beforeEach(() => {
  mocks.state = makeEmptyState();
  mocks.workspace = {
    id: 'ws-be1',
    name: 'BE1 Workspace',
    ownerId: 'u-owner',
    revision: 20,
    access: { role: 'member', canManageMembers: false, hidden: [] },
  };
  mocks.perms = new Set<string>();
  mocks.session.user = { id: 'u-be1', displayName: 'BE1 User' };
  mocks.route = { view: 'invoices', id: undefined, section: undefined, detail: undefined };
  mocks.run.mockClear();
  mocks.go.mockClear();
  resetMistAuthRecheckCooldownForTest();
});

afterEach(() => {
  document.body.innerHTML = '';
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('Wave BE1 regressions: Finance difference writeoff, Production/Customs/Claim/QC/Rebate permission alignment, authService & FabricCosting body deadlines, and sync/SSE abort guards', () => {
  it('BE1-01 (P0/P1): InvoicePage allows standard finance (invoices:reconcile without invoices:approve:writeoff) to submit difference writeoff', async () => {
    mocks.perms = new Set(['invoices:read', 'invoices:reconcile', 'vouchers:read']);
    mocks.state!.invoices.push({
      id: 'inv-diff-1',
      code: 'CI-2026-0001',
      orderId: 'ord-1',
      order: 'SO-G-26-001',
      customerId: 'c-1',
      customer: 'Demo Buyer',
      due: '2026-10-30',
      amount: 100,
      open: 0.5,
      currency: 'USD',
      issuedAt: '2026-10-01',
      financeStatus: 'confirmed',
    } as any);
    mocks.route = { view: 'invoices', id: 'inv-diff-1' };

    const { host, unmount } = renderEl(<InvoicePage />);
    try {
      const diffBtn = [...host.querySelectorAll('button')].find(b => b.textContent?.includes('尾差核销')) as HTMLButtonElement | undefined;
      expect(diffBtn).toBeTruthy();
      expect(diffBtn!.disabled).toBe(false);
      await act(async () => { diffBtn!.click(); });

      const reasonArea = document.body.querySelector('textarea') as HTMLTextAreaElement | null;
      expect(reasonArea).toBeTruthy();
      await act(async () => { setFieldValue(reasonArea!, '银行汇兑尾差'); });

      const submitBtn = [...document.body.querySelectorAll('[role="dialog"] button')].find(b => b.textContent?.trim() === '核销') as HTMLButtonElement | undefined;
      expect(submitBtn).toBeTruthy();
      await act(async () => { submitBtn!.click(); });

      expect(mocks.run).toHaveBeenCalledWith(
        expect.objectContaining({
          type: 'finance.receivable.writeoff',
          payload: expect.objectContaining({ invoiceId: 'inv-diff-1', kind: 'difference', amount: 0.5 }),
        }),
        expect.anything(),
      );
    } finally {
      unmount();
    }
  });

  it('BE1-02 (P1): ProductionPage gates production.update/move/delay on orders:write (not production:write)', () => {
    const state = mocks.state!;
    state.orders.push({ id: 'o-1', code: 'SO-G-26-001', type: 'garment', customerId: 'c-1', customer: 'Demo', currency: 'USD', due: '2026-11-20', state: '已批准', lines: 1, qty: 100, amount: 1000, ownerId: 'u-be1', owner: 'BE1', progress: 0, checklist: [], createdAt: NOW, updatedAt: NOW } as any);
    state.orderLines.push({ id: 'ol-1', orderId: 'o-1', name: 'Jacket', style: 'ST-1', qty: 100, unit: '件', price: 10, made: 0, qc: 0 } as any);
    state.productions.push({ id: 'p-1', code: 'PR-1', orderId: 'o-1', lineId: 'ol-1', order: 'SO-G-26-001', name: 'Jacket', factory: 'Mill A', qty: 100, pct: 30, col: 'making', due: '2026-11-10', img: 'garment' } as any);
    mocks.route = { view: 'production-board', id: 'p-1' };

    // 1) QC role with production:write ONLY (no orders:write) -> cannot see 登记延期 or 保存进度
    mocks.perms = new Set(['production:read', 'production:write']);
    const qcView = renderEl(<ProductionPage />);
    try {
      const buttons = [...document.body.querySelectorAll('button')].map(b => b.textContent || '');
      expect(buttons.some(t => t.includes('登记延期'))).toBe(false);
      expect(buttons.some(t => t.includes('保存进度'))).toBe(false);
    } finally {
      qcView.unmount();
    }

    // 2) Order role with orders:write + production:read (no production:write) -> CAN see 登记延期 & 保存进度
    mocks.perms = new Set(['production:read', 'orders:write']);
    const ordView = renderEl(<ProductionPage />);
    try {
      const buttons = [...document.body.querySelectorAll('button')].map(b => b.textContent || '');
      expect(buttons.some(t => t.includes('登记延期'))).toBe(true);
      expect(buttons.some(t => t.includes('保存进度'))).toBe(true);
    } finally {
      ordView.unmount();
    }
  });

  it('BE1-03 (P1): CustomsPage aligns submitted attachment upload, customs:clear-only controls, and tax:read RebateClaimBlock', () => {
    const state = mocks.state!;
    state.fulfillment.shipments.push({
      id: 'sh-1',
      code: 'SHP-26-001',
      domain: 'garment',
      customer: 'Demo Buyer',
      mode: 'sea',
      portOfLoading: 'Shanghai',
      portOfDischarge: 'LA',
      incoterm: 'FOB',
      state: 'ready',
      plannedDate: '2026-10-28',
      lines: [],
    } as any);
    state.fulfillment.customs.push({
      id: 'cus-1',
      code: 'CUS-26-001',
      shipmentId: 'sh-1',
      status: 'submitted',
      declarationNo: 'DEC-001',
      broker: 'Broker A',
      hsCode: '62019300',
      origin: '中国',
      tradeMode: '一般贸易',
      declaredAt: '2026-10-24',
      clearedAt: '',
      evidence: '',
      fileIds: [],
      note: '',
    } as any);
    mocks.route = { view: 'customs', id: 'cus-1' };

    // 1) customs:write ONLY on submitted record -> NO file upload dropzone (would 403 on server)
    mocks.perms = new Set(['customs:read', 'customs:write']);
    const writeOnly = renderEl(<CustomsPage />);
    try {
      expect(document.body.querySelector('input[type="file"]')).toBeNull();
    } finally {
      writeOnly.unmount();
    }

    // 2) customs:clear + tax:read ONLY (NO customs:write, NO invoices:read) -> CAN see 登记海关放行, file upload, and 退税申报 block
    mocks.perms = new Set(['customs:read', 'customs:clear', 'tax:read']);
    const clearAndTax = renderEl(<CustomsPage />);
    try {
      const buttons = [...document.body.querySelectorAll('button')].map(b => b.textContent || '');
      expect(buttons.some(t => t.includes('登记海关放行'))).toBe(true);
      expect(buttons.some(t => t.includes('更正申报信息'))).toBe(true);
      expect(document.body.querySelector('input[type="file"]')).not.toBeNull();
      expect(document.body.textContent).toContain('退税');
    } finally {
      clearAndTax.unmount();
    }
  });

  it('BE1-04 (P1): ClaimCoordinationPanel allows settlement receipts when bankAccounts is hidden, while filtering closed accounts and rebate-used receipts when visible', () => {
    const state = mocks.state!;
    state.receipts.push(
      { id: 'r-ok', code: 'BR-1', date: '2026-10-20', payer: 'Mill A', amount: 500, remaining: 500, currency: 'CNY', accountId: 'ba-1', state: 'unmatched' } as any,
      { id: 'r-closed', code: 'BR-2', date: '2026-10-20', payer: 'Mill A', amount: 500, remaining: 500, currency: 'CNY', accountId: 'ba-closed', state: 'unmatched' } as any,
      { id: 'r-rebate', code: 'BR-3', date: '2026-10-20', payer: 'Tax', amount: 500, remaining: 500, currency: 'CNY', accountId: 'ba-1', state: 'unmatched' } as any,
    );
    state.exportRebate = {
      rates: [],
      claims: [{
        id: 'rc-1', code: 'RB-1', customsId: 'c-1', state: 'approved', expected: 500,
        lines: [], receipts: [{ id: 'rr-1', receiptId: 'r-rebate', receiptCode: 'BR-3', amount: 100, date: '2026-10-21' }],
      }],
    } as any;
    const claim: any = {
      id: 'cl-1', code: 'CLM-1', orderId: 'o-1', customer: 'Buyer', state: 'Approved', dispositions: [],
      coordination: {
        notices: [],
        verifications: [],
        recoveries: [{ id: 'rec-1', supplierId: 's-1', supplierName: 'Mill A', method: 'payment', state: 'Agreed', requested: 300, agreed: 300, settled: 0, currency: 'CNY', settlements: [] }],
      },
    };

    // 1) Hidden bankAccounts -> r-ok still selectable, r-rebate filtered out
    mocks.workspace.access.hidden = [{ key: 'bankAccounts', label: '银行账户', permissions: ['vouchers:write'] }];
    state.bankAccounts = [];
    const openedSpecs: any[] = [];
    const hiddenView = renderEl(
      <ClaimCoordinationPanel
        claim={claim}
        state={state}
        busy={false}
        can={{ write: true, qc: false, finance: true, approve: false }}
        command={vi.fn(async () => ({}))}
        openEditor={spec => openedSpecs.push(spec)}
      />,
    );
    try {
      const btn = [...hiddenView.host.querySelectorAll('button')].find(b => b.textContent?.includes('对应到账')) as HTMLButtonElement | undefined;
      expect(btn).toBeTruthy();
      act(() => btn!.click());
      const receiptOpts = openedSpecs[0].fields.find((f: any) => f.key === 'receiptId').options.map((o: any) => o.value);
      expect(receiptOpts).toContain('r-ok');
      expect(receiptOpts).not.toContain('r-rebate');
    } finally {
      hiddenView.unmount();
    }

    // 2) Visible bankAccounts -> r-closed excluded alongside r-rebate
    mocks.workspace.access.hidden = [];
    state.bankAccounts = [
      { id: 'ba-1', code: 'BA-1', currency: 'CNY', closed: false } as any,
      { id: 'ba-closed', code: 'BA-2', currency: 'CNY', closed: true } as any,
    ];
    openedSpecs.length = 0;
    const visView = renderEl(
      <ClaimCoordinationPanel
        claim={claim}
        state={state}
        busy={false}
        can={{ write: true, qc: false, finance: true, approve: false }}
        command={vi.fn(async () => ({}))}
        openEditor={spec => openedSpecs.push(spec)}
      />,
    );
    try {
      const btn = [...visView.host.querySelectorAll('button')].find(b => b.textContent?.includes('对应到账')) as HTMLButtonElement | undefined;
      act(() => btn!.click());
      const receiptOpts = openedSpecs[0].fields.find((f: any) => f.key === 'receiptId').options.map((o: any) => o.value);
      expect(receiptOpts).toContain('r-ok');
      expect(receiptOpts).not.toContain('r-closed');
      expect(receiptOpts).not.toContain('r-rebate');
    } finally {
      visView.unmount();
    }
  });

  it('BE1-05 (P1): QcDispositionPanel hides chargeback without procurement:write/reports:admin and hides rework/concession on closed branch', () => {
    const state = mocks.state!;
    state.fulfillment.purchases.push({ id: 'po-1', code: 'PO-1', state: 'approved', orderId: 'o-1', lineId: 'ol-1', currency: 'CNY', quantity: 100, price: 20 } as any);
    state.productions.push({ id: 'p-1', code: 'PR-1', orderId: 'o-1', lineId: 'ol-1', sourcePurchaseId: 'po-1', closed: false } as any);
    state.fulfillment.qcReports.push({ id: 'rep-1', result: 'reject' } as any);
    const task: any = { id: 'qt-1', kind: 'production', state: 'blocked', factory: 'Mill A', reportIds: ['rep-1'], source: { kind: 'orderLine', orderId: 'o-1', lineId: 'ol-1', productionId: 'p-1' } };

    // 1) orders:write only -> choice cards exclude 工厂扣款
    mocks.perms = new Set(['orders:write', 'qc:read']);
    const v1 = renderEl(<QcDispositionPanel task={task} state={state} canDispose={true} locked={false} />);
    try {
      const openBtn = [...v1.host.querySelectorAll('button')].find(b => b.textContent?.includes('选择处置方式')) as HTMLButtonElement;
      expect(openBtn).toBeTruthy();
      act(() => openBtn.click());
      expect(document.body.textContent).toContain('返工');
      expect(document.body.textContent).not.toContain('工厂扣款');
    } finally {
      v1.unmount();
    }

    // 2) Closed production branch + no procurement:write -> no action button rendered at all
    state.productions[0].closed = true;
    const v2 = renderEl(<QcDispositionPanel task={task} state={state} canDispose={true} locked={false} />);
    try {
      expect(v2.host.querySelector('button')).toBeNull();
    } finally {
      v2.unmount();
    }
  });

  it('BE1-06 (P1): authService.renewSessionIfDue enforces timeout across hung res.text() body and releases renewal single-flight lock', async () => {
    vi.useFakeTimers();
    vi.resetModules();
    localStorage.clear();
    sessionStorage.clear();
    const auth = await import('../../../../services/authService');
    const header = btoa(JSON.stringify({ alg: 'HS256' }));
    const oldIat = Math.floor(Date.now() / 1000) - 36 * 3600;
    const payload = btoa(JSON.stringify({ iat: oldIat, exp: oldIat + 72 * 3600, remember: true }));
    const staleJwt = `${header}.${payload}.sig`;
    await auth.adoptIssuedSession(staleJwt, { id: 'u-1', displayName: 'Tester', email: 't@demo.local', roles: ['member'], permissions: ['orders:read'] } as any);

    let call = 0;
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => {
      call += 1;
      if (call === 1) {
        // Headers arrive immediately, but body hangs forever!
        return { ok: true, status: 200, text: () => new Promise<string>(() => {}) } as any;
      }
      const freshIat = Math.floor(Date.now() / 1000);
      const freshPayload = btoa(JSON.stringify({ iat: freshIat, exp: freshIat + 72 * 3600, remember: true }));
      return { ok: true, status: 200, text: async () => JSON.stringify({ token: `${header}.${freshPayload}.sig2` }) } as any;
    });

    const firstPromise = auth.renewSessionIfDue();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(9000);
    });
    expect(await firstPromise).toBe(false);

    // Single-flight lock must be released so next call succeeds!
    expect(await auth.renewSessionIfDue()).toBe(true);
    expect(call).toBe(2);
  });

  it('BE1-08 (P1): FabricCostCalculatorPanel aborts hung remote calc res.json() via withRequestDeadline and displays timeout error', async () => {
    vi.useFakeTimers();
    let n = 0;
    const ctx: MistContext = {
      id: () => `fc-${++n}`,
      consumeBusinessNumber: (p: string) => `${p}-2026-${String(++n).padStart(4, '0')}`,
      now: NOW,
      actorId: 'u-be1',
      actorName: 'BE1 User',
      members: [{ id: 'u-be1', name: 'BE1 User', active: true, groups: ['fabric', 'garment'] }],
      can: () => true,
    };
    let r = applyMistCommand(mocks.state!, {
      type: 'platform.fabricCost.material.save',
      payload: { name: '主纤维 A', spec: '合成规格', fiberKey: 'fiber_a', pricePerKg: 100 },
    }, ctx);
    r = applyMistCommand(r.state, {
      type: 'platform.fabricCost.standard.save',
      payload: {
        supplierName: '合成测试厂',
        active: true,
        effectiveFrom: '2026-10-01',
        orderTiers: [{ id: 'tier-std', label: '标准单', colorCondition: { maxColors: 2 }, minMeters: 500, processingAdjustment: 0, normalYieldFactor: 1.15, specialFiberYieldFactors: {} }],
        baseFeeMatrix: { primaryFiberThreshold: 60, primaryFiberKeys: ['fiber_a'], yarnCountTiers: [{ yarnCount: 10, highTierFee: 20, blendTierFee: 15 }] },
        weightRules: { baseMinGsm: 400, baseMaxGsm: 500, heavyTiers: [], manualReviewAboveGsm: 800 },
        selvedgeTextFee: 2,
        seriesAddons: [],
        specialBlendAddons: [],
        finishAddons: [],
        widthReferenceCm: 150,
      },
    } as any, ctx);
    (r.state.platform!.fabricCostStandards![0] as any).costCatalogRedacted = true;
    mocks.state = r.state;
    mocks.perms = new Set(['pricing:read']);

    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => ({
      ok: true,
      status: 200,
      json: () => new Promise(() => {}),
    }) as any);

    const { host, unmount } = renderEl(<FabricCostCalculatorPanel />);
    try {
      const inputs = [...host.querySelectorAll('input')];
      const selects = [...host.querySelectorAll('select')];
      // Select material + fill 100% composition, gsm=450, yarnCount=10, orderMeters=1000
      const matSelect = selects.find(s => [...s.options].some(o => o.textContent?.includes('主纤维 A')));
      expect(matSelect).toBeTruthy();
      await act(async () => {
        const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')?.set;
        setter?.call(matSelect!, matSelect!.options[[...matSelect!.options].findIndex(o => o.textContent?.includes('主纤维 A'))].value);
        matSelect!.dispatchEvent(new Event('change', { bubbles: true }));
      });
      const byAria = (label: string) => host.querySelector(`input[aria-label="${label}"]`) as HTMLInputElement | null;
      const gsmInput = byAria('米克重（g/m）');
      const ycInput = byAria('纱支');
      const metersInput = byAria('起订米数（米）');
      const ratioInput = byAria('成分 1 占比');
      expect(gsmInput && ycInput && metersInput && ratioInput).toBeTruthy();
      await act(async () => {
        setFieldValue(gsmInput!, '450');
        setFieldValue(ycInput!, '10');
        setFieldValue(metersInput!, '1000');
        setFieldValue(ratioInput!, '100');
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(350);
      });
      expect(fetchSpy).toHaveBeenCalled();
      await act(async () => {
        await vi.advanceTimersByTimeAsync(15_500);
      });
      expect(host.textContent).toContain('请求超时');
    } finally {
      unmount();
    }
  });

  it('BE1-09 (P2): RebateClaimBlock hides withdraw on approved claim without tax:approve and blocks self-approval (SoD) on filed claim', () => {
    mocks.perms = new Set(['tax:read', 'tax:write', 'tax:approve', 'invoices:reconcile', 'sensitive:tax_base']);
    const state = mocks.state!;
    state.fulfillment.customs.push({ id: 'cus-rb', code: 'CUS-RB', shipmentId: 'sh-rb', status: 'cleared', declarationNo: 'D-RB', clearedAt: '2026-10-20', fileIds: [] } as any);
    state.exportRebate = {
      rates: [{ id: 'rt-1', code: 'FXR', hsCode: '6201', rate: '13', effectiveFrom: '2026-01-01', basis: '公告' }],
      claims: [{
        id: 'cl-rb', code: 'RB-2026-0001', customsId: 'cus-rb', state: 'filed', expected: 1000, rateId: 'rt-1',
        actorId: 'u-be1', actor: 'BE1 User', filedAt: '2026-10-21',
        lines: [], receipts: [],
      }],
    } as any;

    // 1) Filed claim by same user u-be1 -> 登记税务核准 button disabled with SoD reason
    const vFiled = renderEl(
      <RebateClaimBlock
        state={state}
        customs={state.fulfillment.customs[0]}
        canWrite={true}
        canApprove={true}
        canReconcile={true}
        locked={false}
        open={vi.fn()}
        run={vi.fn(async () => ({}))}
      />,
    );
    try {
      const approveBtn = [...vFiled.host.querySelectorAll('button')].find(b => b.textContent?.includes('登记税务核准')) as HTMLButtonElement | undefined;
      expect(approveBtn).toBeTruthy();
      expect(approveBtn!.disabled).toBe(true);
      expect(approveBtn!.title).toContain('不能核准本人');
    } finally {
      vFiled.unmount();
    }

    // 2) Approved claim when !canApprove -> 撤回申报 hidden
    state.exportRebate.claims[0].state = 'approved';
    const vApproved = renderEl(
      <RebateClaimBlock
        state={state}
        customs={state.fulfillment.customs[0]}
        canWrite={true}
        canApprove={false}
        canReconcile={true}
        locked={false}
        open={vi.fn()}
        run={vi.fn(async () => ({}))}
      />,
    );
    try {
      const withdrawBtn = [...vApproved.host.querySelectorAll('button')].find(b => b.textContent?.includes('撤回申报'));
      expect(withdrawBtn).toBeUndefined();
    } finally {
      vApproved.unmount();
    }
  });
});
