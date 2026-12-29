// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, getByRole, queryByRole } from '@testing-library/dom';
import { View } from '../../../../types';
import { MistRoot, ToastProvider } from '../../../../components/mist';
import { createMistState, type MistContext, type MistState } from '../../../../server/src/shared/mistWorkspace';
import { dueReportSchedules } from '../../../../server/src/shared/mistReportSchedules';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

const mocks = vi.hoisted(() => ({
  perms: new Set<string>(['*']),
  views: new Set<string>(),
  user: { id: 'u-1', displayName: '测试员', email: 'u1@demo.local', companyId: 'co-1' } as any,
  state: null as MistState | null,
  workspace: {
    id: 'ws-1',
    name: '演示公司',
    revision: 5,
    ownerId: 'owner-1',
    access: { role: 'member', canManageCompany: true, canManageMembers: false, companyLibrary: true, hidden: [] as any[] },
  } as any,
  route: { view: 'quotations', section: undefined as string | undefined, id: undefined as string | undefined } as any,
  go: vi.fn(),
  run: vi.fn(async () => ({ revision: 6, result: { id: 'new-1' } })),
}));

vi.mock('../runtime/auth', async () => {
  const actual = await vi.importActual<typeof import('../runtime/auth')>('../runtime/auth');
  const session = () => ({
    status: 'authenticated' as const,
    sessionKey: 'bh1-session',
    localMode: false,
    user: mocks.user,
    hasPermission: (...scopes: string[]) => mocks.perms.has('*') || scopes.some(s => mocks.perms.has(s)),
    hasRole: () => false,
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
  };
});

vi.mock('../nav', async () => {
  const actual = await vi.importActual<typeof import('../nav')>('../nav');
  return {
    ...actual,
    useNav: () => ({
      route: mocks.route,
      go: mocks.go,
      theme: 'light' as const,
      toggleTheme: vi.fn(),
      openPalette: vi.fn(),
      openAI: vi.fn(),
    }),
    useOptionalNav: () => ({
      route: mocks.route,
      go: mocks.go,
      theme: 'light' as const,
      toggleTheme: vi.fn(),
      openPalette: vi.fn(),
      openAI: vi.fn(),
    }),
  };
});

vi.mock('../runtime/routeDraft', () => ({
  useRouteDraft: <T,>(init: T | (() => T)) => React.useState(init),
  useRouteScope: () => ({ version: 1, key: 'bh1-scope', isCurrent: () => true }),
}));

vi.mock('./modules/useUnsavedGuard', () => ({
  useUnsavedGuard: () => ({
    guard: (fn: () => void) => fn(),
    release: vi.fn(),
    restore: vi.fn(),
    dialog: null,
  }),
}));

vi.mock('../runtime/authRecheck', () => ({
  requestMistAuthRecheck: vi.fn(),
}));

import { AiGuideProvider, scanVisibleGuideTargets, useAiGuide } from '../runtime/aiGuide';
import { collectLiveUiObservation } from '../runtime/uiObservation';
import { rebateAccess } from './modules/RebatePanel';
import { reportSheet } from './modules/ReportSchedules';
import { QuotationCostingPage } from './modules/QuotationCostingPage';
import { InternalSupplyFields } from './InternalSupplyFields';
import { ProductPage } from './modules/ProductsPage';
import { GarmentMaterials } from './GarmentMaterials';
import { ClaimCoordinationPanel } from './modules/ClaimCoordination';
import { BaseDataImportButton } from './modules/BaseDataImport';
import { accountAccessApi } from '../runtime/accountAccess';
import { platformAdminApi } from '../runtime/platformAdmin';
import { clearOrganizationContextCache, useOrganizationContext } from '../runtime/organizationContext';

function makeState(): MistState {
  let seq = 0;
  const ctx: MistContext = { id: () => `bh1-${++seq}`, actorId: 'u-1', actorName: '测试员', now: '2026-12-29T09:00:00.000Z' };
  return createMistState(ctx, 'demo');
}

function makeVisibleRect(el: HTMLElement) {
  el.getBoundingClientRect = () => ({
    x: 10, y: 10, left: 10, top: 10, right: 200, bottom: 40, width: 190, height: 30, toJSON: () => ({}),
  } as DOMRect);
}

describe('Wave BH1: guide sensitive redaction, report/rebate perms, quotation costing, markup/product locks, continuation abort, runtime clients & module guards', () => {
  let host: HTMLDivElement;
  let root: ReturnType<typeof createRoot> | null = null;

  beforeEach(() => {
    mocks.perms = new Set(['*']);
    mocks.views = new Set();
    mocks.user = { id: 'u-1', displayName: '测试员', email: 'u1@demo.local', companyId: 'co-1' };
    mocks.state = makeState();
    mocks.workspace = {
      id: 'ws-1',
      name: '演示公司',
      revision: 5,
      ownerId: 'owner-1',
      access: { role: 'member', canManageCompany: true, canManageMembers: false, companyLibrary: true, hidden: [] },
    };
    mocks.route = { view: 'quotations', section: undefined, id: undefined };
    mocks.go.mockReset();
    mocks.run.mockReset();
    mocks.run.mockResolvedValue({ revision: 6, result: { id: 'new-1' } });
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
  });

  afterEach(async () => {
    clearOrganizationContextCache();
    vi.restoreAllMocks();
    vi.useRealTimers();
    if (root) {
      await act(async () => { root!.unmount(); });
      root = null;
    }
    host.remove();
  });

  it('BH1-01: strips currentValue/options for sensitive non-native controls and skips hidden/ignored/sensitive radioGroups in UI observation', () => {
    host.innerHTML = `
      <div class="mist-root">
        <div class="mist-canvas">
          <div class="mist-field" role="group" data-ai-sensitive="true">
            <span class="mist-field-label">银行账号选择</span>
            <button role="radio" aria-checked="true" aria-label="ICBC-6222-8888">ICBC-6222-8888</button>
          </div>
          <div class="mist-field" role="group" data-ai-guide-ignore="true">
            <span class="mist-field-label">忽略分组</span>
            <button role="radio" aria-checked="true" aria-label="IGNORED-VAL">IGNORED-VAL</button>
          </div>
          <div class="mist-field" role="group" style="display:none">
            <span class="mist-field-label">隐藏分组</span>
            <button role="radio" aria-checked="true" aria-label="HIDDEN-VAL">HIDDEN-VAL</button>
          </div>
          <div role="radiogroup" data-ai-guide="secret.rg" data-ai-guide-label="API Secret 模式" data-ai-sensitive="true">
            <button role="radio" aria-checked="true" aria-label="LIVE-SECRET-KEY">LIVE-SECRET-KEY</button>
          </div>
          <button role="switch" aria-checked="true" data-ai-guide="secret.sw" data-ai-guide-label="密钥开关" data-ai-sensitive="true">开</button>
          <button role="combobox" data-ai-guide="secret.cb" data-ai-guide-label="银行账号" data-ai-guide-value="6222-9999-1234" data-ai-guide-options="6222-9999-1234|6222-0000-5678">6222-9999-1234</button>
        </div>
      </div>
    `;
    host.querySelectorAll<HTMLElement>('*').forEach(el => {
      if ((el as HTMLElement).style.display !== 'none') makeVisibleRect(el);
    });
    const targets = scanVisibleGuideTargets(host);
    for (const key of ['secret.rg', 'secret.sw', 'secret.cb']) {
      const t = targets.find(x => x.key === key);
      expect(t).toBeDefined();
      expect(t?.currentValue).toBeUndefined();
      expect(t?.options).toBeUndefined();
    }
    const obs = collectLiveUiObservation('测试页', host);
    const serialized = JSON.stringify(obs);
    expect(serialized).not.toContain('ICBC-6222-8888');
    expect(serialized).not.toContain('IGNORED-VAL');
    expect(serialized).not.toContain('HIDDEN-VAL');
    expect(serialized).not.toContain('LIVE-SECRET-KEY');
    expect(serialized).not.toContain('6222-9999-1234');
  });

  it('BH1-02: excludes margin from dueReportSchedules without sensitive:profit and masks rebateAccess/reportSheet when canReadTaxBase=false even with empty claims/bills', () => {
    const state = mocks.state!;
    state.exportRebate = { claims: [] };
    state.payables = { ...(state.payables || {}), bills: [], payments: [], requests: [], plans: [], deductions: [], allocations: [], settlements: [], prepaymentMoves: [] } as any;
    (state as any).reportSchedules = [
      { id: 'rs-m', ownerId: 'u-1', owner: '测试员', kind: 'margin', every: 'week', day: 1, to: 'a@demo.local', note: '', active: true, createdAt: '2026-12-01T00:00:00Z' },
      { id: 'rs-c', ownerId: 'u-1', owner: '测试员', kind: 'cash', every: 'week', day: 1, to: 'a@demo.local', note: '', active: true, createdAt: '2026-12-01T00:00:00Z' },
    ];
    expect(dueReportSchedules(state, 'u-1', '2026-12-29', true, false).map(d => d.schedule.kind)).toEqual(['cash']);
    expect(dueReportSchedules(state, 'u-1', '2026-12-29', true, true).map(d => d.schedule.kind)).toEqual(['margin', 'cash']);
    expect(rebateAccess(state, [], false)).toBe('masked');
    expect(rebateAccess(state, [], true)).toBe('full');
    const cashSheet = reportSheet(state, 'cash', '2026-12-29', [], false);
    if (cashSheet.rows.length > 0) {
      expect(cashSheet.rows[0][7]).toBe('已隐藏');
    }
  });

  it('BH1-03: QuotationCostingPage gates editing on cost-read perm and removes supplier mode when lacking suppliers:read', async () => {
    const state = mocks.state!;
    const q = state.market.quotations[0];
    q.status = 'Draft';
    q.approval = null;
    q.convertedOrderId = null;
    const line = q.lines[0];
    q.costingSnapshots = [];
    mocks.route = { view: 'quotations', id: q.id, section: `costing:${line.id}` };

    // Case 1: quotations:write WITHOUT cost-read perm -> read-only banner
    mocks.perms = new Set(['quotations:read', 'quotations:write']);
    await act(async () => {
      root!.render(<MistRoot><ToastProvider><QuotationCostingPage /></ToastProvider></MistRoot>);
    });
    expect(host.textContent).toContain('没有报价成本查看权限');

    // Case 2: quotations:write + sensitive:cost WITHOUT suppliers:read -> breakdown mode, no supplier option
    mocks.perms = new Set(['quotations:read', 'quotations:write', 'sensitive:cost']);
    await act(async () => {
      root!.render(<MistRoot><ToastProvider><QuotationCostingPage /></ToastProvider></MistRoot>);
    });
    const modeSelect = getByRole(host, 'combobox', { name: '核算路径' }) as HTMLSelectElement;
    expect(modeSelect.value).toBe('breakdown');
    const optionValues = Array.from(modeSelect.options).map(o => o.value);
    expect(optionValues).toEqual(['breakdown']);
  });

  it('BH1-04 & BH1-05: InternalSupplyFields locks unchecking when markupMasked, and ProductsPage locks unit/currency when hasApprovedCost without cost perm', async () => {
    // BH1-04: InternalSupplyFields with markupMasked and !canEditMarkup disables checkbox
    const onChange = vi.fn();
    await act(async () => {
      root!.render(
        <MistRoot>
          <InternalSupplyFields
            type="fabric"
            canEditMarkup={false}
            members={[{ id: 'm-1', name: '接单员', active: true, groups: ['garment'] } as any]}
            value={{
              kind: 'internal',
              poNumber: '',
              confirmationFileIds: [],
              internalPurpose: '成衣大货',
              receiver: '',
              paymentMethod: 'OTHER',
              depositPercent: 0,
              paymentNote: '',
              incoterm: '内部交接',
              deliveryPlace: '',
              internalSupply: { group: 'garment', receiverId: 'm-1', markupMasked: true } as any,
            }}
            onChange={onChange}
          />
        </MistRoot>,
      );
    });
    const cb = getByRole(host, 'checkbox', { name: '供给成衣订单' }) as HTMLInputElement;
    expect(cb.disabled).toBe(true);

    // BH1-05: ProductsPage locks unit & currency for hasApprovedCost product without cost-read perm
    const state = mocks.state!;
    const prod = state.market.products[0];
    prod.cost = '';
    prod.costMasked = true;
    prod.hasApprovedCost = true;
    prod.category = 'garment';
    prod.unit = '件';
    prod.currency = 'USD';
    mocks.perms = new Set(['products:read', 'products:write']);
    mocks.route = { view: 'products', id: prod.id };

    await act(async () => {
      root!.render(<MistRoot><ToastProvider><ProductPage /></ToastProvider></MistRoot>);
    });
    const editBtn = getByRole(host, 'button', { name: '编辑' });
    await act(async () => { editBtn.click(); });
    for (let s = 0; s < 5 && !host.querySelector('[aria-label="计量单位"]'); s++) {
      const nextBtn = queryByRole(host, 'button', { name: '下一步' });
      if (!nextBtn) break;
      await act(async () => { nextBtn.click(); });
    }
    const unitControl = host.querySelector('[aria-label="计量单位"]') as HTMLInputElement | HTMLSelectElement;
    expect(unitControl).not.toBeNull();
    expect(unitControl.disabled).toBe(true);
    for (let s = 0; s < 5 && !host.querySelector('[aria-label="币种"]'); s++) {
      const nextBtn = queryByRole(host, 'button', { name: '下一步' });
      if (!nextBtn) break;
      await act(async () => { nextBtn.click(); });
    }
    const currControl = host.querySelector('[aria-label="币种"]') as HTMLInputElement | HTMLSelectElement;
    expect(currControl).not.toBeNull();
    expect(currControl.disabled).toBe(true);
  });

  it('BH1-06: AiGuideProvider aborts in-flight continuation signal on cancel/stop', async () => {
    vi.useFakeTimers();
    let capturedSignal: AbortSignal | undefined;
    let api!: ReturnType<typeof useAiGuide>;
    const contHandler = vi.fn(async (ctx: any) => {
      capturedSignal = ctx.signal;
      return new Promise<null>(() => {});
    });
    function Harness() {
      const [view, setView] = React.useState('home');
      function Probe() {
        api = useAiGuide();
        return null;
      }
      return (
        <MistRoot>
          <AiGuideProvider
            scopeKey="ws-bh1:u-1"
            currentView={view}
            renderOverlay={false}
            continuationSettleMs={100}
            agentStepDelayMs={0}
            onNavigate={next => {
              window.history.replaceState(null, '', `/?view=${encodeURIComponent(next)}`);
              setView(next);
            }}
            onRequestContinuation={contHandler}
          >
            <Probe />
          </AiGuideProvider>
        </MistRoot>
      );
    }
    await act(async () => {
      root!.render(<Harness />);
    });
    act(() => {
      expect(api.startGuide(
        [{ target: 'nav.orders', title: '前往订单', tip: '打开订单页', action: 'navigate', value: 'orders', continueAfterMount: true }],
        { intent: '测试续接' },
      )).toBe(true);
    });
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
      await vi.advanceTimersByTimeAsync(500);
    });
    expect(contHandler).toHaveBeenCalledTimes(1);
    expect(capturedSignal).toBeDefined();
    expect(capturedSignal?.aborted).toBe(false);
    await act(async () => {
      api.stopGuide();
    });
    expect(capturedSignal?.aborted).toBe(true);
  });

  it('BH1-07: accountAccessApi, platformAdminApi, and organizationContext handle 200 null JSON and stalled response.json() timeouts cleanly', async () => {
    // 1. accountAccessApi: 200 null -> SERVICE_UNAVAILABLE (no TypeError)
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response('null', { status: 200, headers: { 'Content-Type': 'application/json' } }),
    );
    await expect(accountAccessApi.requestRecovery('test@demo.local')).rejects.toMatchObject({ code: 'SERVICE_UNAVAILABLE' });

    // 2. platformAdminApi: 200 null -> INVALID_RESPONSE
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response('null', { status: 200, headers: { 'Content-Type': 'application/json' } }),
    );
    await expect(platformAdminApi.list()).rejects.toMatchObject({ code: 'INVALID_RESPONSE' });

    // 3. accountAccessApi: stalled response.json() timeout -> REQUEST_UNCONFIRMED
    vi.useFakeTimers();
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce({
      ok: true,
      status: 200,
      headers: new Headers(),
      json: () => new Promise(() => {}),
    } as unknown as Response);
    const hungAcc = accountAccessApi.requestRecovery('timeout@demo.local');
    const accExpect = expect(hungAcc).rejects.toMatchObject({ code: 'REQUEST_UNCONFIRMED' });
    await vi.advanceTimersByTimeAsync(36_000);
    await accExpect;

    // 4. platformAdminApi: stalled response.json() timeout -> TIMEOUT
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce({
      ok: true,
      status: 200,
      headers: new Headers(),
      json: () => new Promise(() => {}),
    } as unknown as Response);
    const hungPlat = platformAdminApi.list();
    const platExpect = expect(hungPlat).rejects.toMatchObject({ code: 'TIMEOUT' });
    await vi.advanceTimersByTimeAsync(31_000);
    await platExpect;

    // 5. organizationContext: stalled response.json() releases singleflight inflight with error=true
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce({
      ok: true,
      status: 200,
      headers: new Headers(),
      json: () => new Promise(() => {}),
    } as unknown as Response);
    let orgState: any;
    function OrgProbe() {
      orgState = useOrganizationContext();
      return null;
    }
    await act(async () => { root!.render(<OrgProbe />); });
    await act(async () => { await vi.advanceTimersByTimeAsync(16_000); });
    expect(orgState.error).toBe(true);
    expect(orgState.loading).toBe(false);
  });

  it('BH1-08: GarmentMaterials requires products:read alongside products:write and excludes held suppliers from quote options', async () => {
    const state = mocks.state!;
    const dev = {
      id: 'dev-bh1-garment',
      code: 'DEV-BH1',
      name: '成衣开发案',
      values: { domain: 'garment', customer: state.customers[0].id },
      trimTasks: [],
    } as any;
    const ver = {
      id: 'ver-bh1-1',
      devId: dev.id,
      label: 'V1',
      sample: 'SMP-V1',
      factory: '样衣厂',
      materialUses: [],
      confirmations: [],
    } as any;
    state.devs.push(dev);
    state.versions.push(ver);
    // Without products:read -> no 选用辅料 button
    mocks.perms = new Set(['products:write']);
    await act(async () => {
      root!.render(<MistRoot><ToastProvider><GarmentMaterials dev={dev} version={ver} /></ToastProvider></MistRoot>);
    });
    expect(queryByRole(host, 'button', { name: '选用辅料' })).toBeNull();

    // With products:read + products:write and a held supplier on trim product -> excluded from offer options
    const heldSup = state.market.suppliers[0];
    state.market.relations.push({
      id: 'rel-hold-sup',
      code: 'REL-H',
      name: heldSup.name,
      category: 'Supplier',
      status: 'active',
      supplierId: heldSup.id,
      aliases: [],
      hold: { reason: '质量异常暂挂', at: '2026-12-20T00:00:00Z', by: '管理员' },
    } as any);
    const trimProd = {
      id: 'prod-trim-bh1',
      sku: 'TR-BH1',
      name: '测试拉链',
      category: 'trimming' as const,
      status: 'active' as const,
      season: 'SS27',
      supplierId: heldSup.id,
      supplierCode: 'SC-1',
      composition: '',
      specification: '5#',
      color: '黑',
      unit: '条',
      cost: '1.2',
      currency: 'CNY',
      sourceDevId: '',
      sourceVersionId: '',
      createdAt: '2026-12-01T00:00:00Z',
      updatedAt: '2026-12-01T00:00:00Z',
      sources: [{ supplierId: heldSup.id, price: '1.2', currency: 'CNY', quoteTerms: { unit: '条', date: '2026-12-10' } }],
    };
    state.market.products.push(trimProd as any);
    mocks.perms = new Set(['products:read', 'products:write']);
    await act(async () => {
      root!.render(<MistRoot><ToastProvider><GarmentMaterials dev={dev} version={ver} /></ToastProvider></MistRoot>);
    });
    const addBtn = getByRole(host, 'button', { name: '选用辅料' });
    await act(async () => { addBtn.click(); });
    const prodSelect = document.body.querySelector('select[aria-label="选用辅料"]') as HTMLSelectElement;
    await act(async () => {
      fireEvent.change(prodSelect, { target: { value: 'prod-trim-bh1' } });
    });
    expect(document.body.querySelector('select[aria-label="供应报价"]')).toBeNull();
  });

  it('BH1-09: ClaimCoordination blocks recovery reduction without external approve perm, and BaseDataImport blocks product import with unauthorized supplier/cost columns', async () => {
    const state = mocks.state!;
    const claim = {
      id: 'cl-bh1',
      code: 'CL-BH1',
      orderId: state.orders[0].id,
      orderCode: state.orders[0].code,
      customerId: state.customers[0].id,
      customer: state.customers[0].name,
      status: 'Open',
      type: 'quality',
      currency: 'USD',
      claimedAmount: 500,
      summary: '色差',
      createdAt: '2026-12-10T00:00:00Z',
      dispositions: [],
      coordination: {
        notices: [],
        checks: [],
        recoveries: [{
          id: 'rec-bh1',
          supplierId: state.market.suppliers[0].id,
          supplierName: state.market.suppliers[0].name,
          currency: 'USD',
          requested: 500,
          basis: '质检核实',
          state: 'Negotiating',
          createdAt: '2026-12-11T00:00:00Z',
          createdBy: '测试员',
          createdById: 'u-1',
        }],
      },
    };
    mocks.perms = new Set(['claims:read', 'claims:write', 'claims:approve']);
    let capturedSpec: any = null;
    await act(async () => {
      root!.render(
        <MistRoot>
          <ToastProvider>
            <ClaimCoordinationPanel
              state={state}
              claim={claim as any}
              actorId="u-1"
              busy={false}
              can={{ write: true, approve: true, qc: false, finance: false }}
              command={vi.fn(async () => undefined)}
              openEditor={(spec: any) => { capturedSpec = spec; }}
            />
          </ToastProvider>
        </MistRoot>,
      );
    });
    const agreeBtn = getByRole(host, 'button', { name: '记录工厂同意' });
    await act(async () => { agreeBtn.click(); });
    const agreedField = capturedSpec?.fields?.find((f: any) => f.key === 'agreed');
    expect(agreedField?.min).toBe(500);
    expect(agreedField?.validate?.(300)).toContain('审批权限');

    // BH1-09 part 2: BaseDataImportButton product import with supplier column without suppliers:read
    mocks.perms = new Set(['products:write', 'products:read']);
    await act(async () => {
      root!.render(<MistRoot><ToastProvider><BaseDataImportButton kind="product" /></ToastProvider></MistRoot>);
    });
    const openImport = getByRole(host, 'button', { name: '批量导入' });
    await act(async () => { openImport.click(); });
    const fileInput = document.body.querySelector('input[type="file"]') as HTMLInputElement;
    const csv = new File(['公司产品编码*,名称*,类别*,供应商,计量单位*,成本单价,币种\nSKU-BH1,测试品,成衣,SUP-01,件,0,CNY'], 'products.csv', { type: 'text/csv' });
    Object.defineProperty(fileInput, 'files', { value: [csv], configurable: true });
    await act(async () => {
      fireEvent.change(fileInput);
      await new Promise(r => setTimeout(r, 50));
    });
    expect(document.body.textContent).toContain('缺少供应商查看权限');
    const submitBtn = getByRole(document.body, 'button', { name: /导入 1 行/ }) as HTMLButtonElement;
    expect(submitBtn.disabled).toBe(true);

    // BH-A3: customer import with grade without relations:admin is blocked pre-submit
    mocks.perms = new Set(['relations:read', 'relations:write']);
    await act(async () => {
      root!.render(<MistRoot><ToastProvider><BaseDataImportButton kind="customer" /></ToastProvider></MistRoot>);
    });
    const openCustImport = getByRole(host, 'button', { name: '批量导入' });
    await act(async () => { openCustImport.click(); });
    const custFileInput = document.body.querySelector('input[type="file"]') as HTMLInputElement;
    const custCsv = new File(['客户编码*,客户名称*,国家/地区*,等级,信用额度,币种\nCUST-BH1,测试客户,US,A,0,USD'], 'customers.csv', { type: 'text/csv' });
    Object.defineProperty(custFileInput, 'files', { value: [custCsv], configurable: true });
    await act(async () => {
      fireEvent.change(custFileInput);
      await new Promise(r => setTimeout(r, 50));
    });
    expect(document.body.textContent).toContain('缺少客户管理权限');
  });
});
