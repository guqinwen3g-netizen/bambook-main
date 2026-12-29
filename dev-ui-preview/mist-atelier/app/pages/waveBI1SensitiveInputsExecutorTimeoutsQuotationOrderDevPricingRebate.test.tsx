// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, getByRole } from '@testing-library/dom';
import { View } from '../../../../types';
import { MistRoot, ToastProvider } from '../../../../components/mist';
import { createMistState, type MistContext, type MistState } from '../../../../server/src/shared/mistWorkspace';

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
  route: { view: 'suppliers', section: undefined as string | undefined, id: undefined as string | undefined } as any,
  go: vi.fn(),
  run: vi.fn(async () => ({ revision: 6, result: { id: 'new-1' } })),
}));

vi.mock('../runtime/auth', async () => {
  const actual = await vi.importActual<typeof import('../runtime/auth')>('../runtime/auth');
  const session = () => ({
    status: 'authenticated' as const,
    sessionKey: 'bi1-session',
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
  useRouteScope: () => ({ version: 1, key: 'bi1-scope', isCurrent: () => true }),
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

import { isSensitiveGuideElement, scanVisibleGuideTargets } from '../runtime/aiGuide';
import { setReactControlValue, UiAgentExecutor } from '../runtime/uiAgentExecutor';
import { loadMistVersion } from '../runtime/versionData';
import { __resetMarketQuotesCacheForTest, useMarketQuotes } from '../runtime/marketQuotes';
import { ModuleEditorPage } from './modules/ModuleWorkbench';
import { SupplierWorkbench } from './modules/SuppliersPage';
import { QuotationWorkbench } from './modules/QuotationsPage';
import { OrderSplitMerge } from './OrderSplitMerge';
import { developmentFactoryOptions } from './DevCreatePage';
import { ProductProfile } from './modules/ProductParts';
import { PricingPage } from './modules/PricingPage';
import { RebateClaimBlock } from './modules/RebatePanel';

function makeDemoState(): MistState {
  let seq = 0;
  const ctx: MistContext = { id: () => `bi1-${++seq}`, actorId: 'u-1', actorName: '测试员', now: '2026-12-29T09:00:00.000Z', can: () => true };
  return createMistState(ctx, 'demo');
}

function mockVisibleRect(el: Element) {
  Object.defineProperty(el, 'getBoundingClientRect', {
    configurable: true,
    value: () => ({ width: 120, height: 32, top: 20, left: 20, right: 140, bottom: 52, x: 20, y: 20, toJSON: () => ({}) }),
  });
}

describe('Wave BI1: sensitive bank inputs, executor sensitive bypasses, runtime timeouts, quotation/order/dev/product/pricing/rebate guards', () => {
  let host: HTMLDivElement;
  let root: ReturnType<typeof createRoot> | null = null;

  beforeEach(() => {
    mocks.perms = new Set(['*']);
    mocks.views = new Set();
    mocks.state = makeDemoState();
    mocks.route = { view: 'suppliers', section: undefined, id: undefined };
    mocks.go.mockReset();
    mocks.run.mockReset();
    mocks.run.mockResolvedValue({ revision: 6, result: { id: 'new-1' } });
    host = document.createElement('div');
    document.body.appendChild(host);
    __resetMarketQuotesCacheForTest();
  });

  afterEach(() => {
    if (root) {
      act(() => root!.unmount());
      root = null;
    }
    host.remove();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  const renderInMist = (node: React.ReactNode) => {
    root = createRoot(host);
    act(() => {
      root!.render(
        <MistRoot theme="light">
          <ToastProvider>{node}</ToastProvider>
        </MistRoot>,
      );
    });
  };

  it('BI1-01: marks supplier accountNo/swift as data-ai-sensitive with name attrs, strips plaintext from guide scans, and masks sensitive confirmation values', () => {
    const supplier = mocks.state!.market.suppliers[0];
    mocks.route = { view: 'suppliers', id: supplier.id, detail: 'full' };
    renderInMist(<SupplierWorkbench attachments={() => null} history={() => null} />);

    const bankSection = document.querySelector('[data-supplier-bank]') as HTMLElement;
    expect(bankSection).toBeTruthy();
    const openBtn = getByRole(bankSection, 'button', { name: /登记收款账户|变更/ });
    act(() => { openBtn.click(); });

    const accountInput = document.querySelector('input[aria-label="账号"]') as HTMLInputElement;
    const swiftInput = document.querySelector('input[aria-label="SWIFT（境外）"]') as HTMLInputElement;
    expect(accountInput).toBeTruthy();
    expect(swiftInput).toBeTruthy();
    expect(accountInput.getAttribute('name')).toBe('accountNo');
    expect(accountInput.getAttribute('data-ai-sensitive')).toBe('true');
    expect(swiftInput.getAttribute('name')).toBe('swift');
    expect(swiftInput.getAttribute('data-ai-sensitive')).toBe('true');
    expect(isSensitiveGuideElement(accountInput)).toBe(true);
    expect(isSensitiveGuideElement(swiftInput)).toBe(true);

    act(() => {
      fireEvent.change(accountInput, { target: { value: '6222021001122334455' } });
      fireEvent.change(swiftInput, { target: { value: 'ICBKCNBJSHG' } });
    });

    const dialog = getByRole(document.body, 'dialog');
    for (const el of [dialog, accountInput, swiftInput, ...Array.from(dialog.querySelectorAll('input, textarea, select, button'))]) {
      mockVisibleRect(el);
    }
    const scanned = scanVisibleGuideTargets(dialog);
    const scannedJson = JSON.stringify(scanned);
    expect(scannedJson).not.toContain('6222021001122334455');
    expect(scannedJson).not.toContain('ICBKCNBJSHG');

    // ModuleEditorPage masks sensitive values in review step
    act(() => root!.unmount());
    root = null;
    renderInMist(
      <ModuleEditorPage
        onClose={() => undefined}
        spec={{
          title: '敏感信息测试',
          initialValues: { accountNo: '6222999988887777', note: '公开备注' },
          fields: [
            { key: 'accountNo', label: '账号', sensitive: true },
            { key: 'note', label: '备注' },
          ],
          submit: async () => undefined,
        }}
      />,
    );
    const nextBtn = getByRole(host, 'button', { name: '下一步' });
    act(() => { nextBtn.click(); });
    expect(host.textContent).toContain('****');
    expect(host.textContent).toContain('公开备注');
    expect(host.textContent).not.toContain('6222999988887777');
  });

  it('BI1-02: UiAgentExecutor refuses to type into sensitive textarea or sensitive OptionInput __custom__ fallback', async () => {
    const container = document.createElement('div');
    container.className = 'mist-root';
    container.innerHTML = `
      <div class="mist-field">
        <label class="mist-field-label">银行账号备注</label>
        <textarea data-ai-guide="field.bank-note" name="bankAccountNote" data-ai-sensitive="true"></textarea>
      </div>
      <div class="mist-field">
        <label class="mist-field-label">收款方式</label>
        <div class="mist-col">
          <select data-ai-guide="field.custom-bank">
            <option value="preset-a">预设A</option>
            <option value="__custom__">其他（手动填写）</option>
          </select>
          <input type="text" name="accountNo" data-ai-sensitive="true" />
        </div>
      </div>
    `;
    host.appendChild(container);
    for (const el of [container, ...Array.from(container.querySelectorAll('*'))]) {
      mockVisibleRect(el);
    }

    const states: Array<{ status: string }> = [];
    const executor = new UiAgentExecutor({
      getRoot: () => container,
      stepDelayMs: 0,
      waitTimeoutMs: 50,
      onStateChange: s => states.push({ status: s.status }),
    });

    executor.start([
      { target: 'field.bank-note', action: 'fill', value: '6222000011112222', title: '填敏感文本域' },
    ]);
    await new Promise(r => setTimeout(r, 40));
    const ta = container.querySelector('textarea') as HTMLTextAreaElement;
    expect(ta.value).toBe('');
    expect(states.some(s => s.status === 'waiting_confirm')).toBe(true);
    executor.stop();

    states.length = 0;
    executor.start([
      { target: 'field.custom-bank', action: 'select', value: '6222333344445555', title: '选自定义敏感项' },
    ]);
    await new Promise(r => setTimeout(r, 40));
    const customInput = container.querySelector('input[name="accountNo"]') as HTMLInputElement;
    expect(customInput.value).toBe('');
    expect(states.some(s => s.status === 'waiting_confirm')).toBe(true);
    executor.stop();
  });

  it('BI1-04: loadMistVersion times out on hanging fetch/json and marketQuotes rejects malformed snapshot without caching', async () => {
    vi.useFakeTimers();
    const hangingFetch = vi.fn(() => new Promise<Response>(() => {}));
    const versionPromise = loadMistVersion({
      href: 'https://bambook.sylway.cloud/',
      baseUrl: '/',
      embeddedVersion: null,
      fetchVersion: hangingFetch as unknown as typeof fetch,
      timeoutMs: 50,
    });
    const versionExpectation = expect(versionPromise).rejects.toThrow(/超时/);
    await vi.advanceTimersByTimeAsync(60);
    await versionExpectation;

    vi.useRealTimers();
    let callCount = 0;
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => {
      callCount += 1;
      if (callCount === 1) {
        return { ok: true, status: 200, json: async () => ({ latest: { bad: true } }) } as Response;
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({ latest: { fx: [{ currency: 'USD', settlementBuy: 7.2, publishedAt: '2026-12-29T01:00:00Z' }], materials: [] } }),
      } as Response;
    });

    function Probe() {
      const q = useMarketQuotes();
      return <div data-testid="fx-count">{q ? q.fx.length : 'null'}</div>;
    }

    renderInMist(<Probe />);
    await act(async () => { await Promise.resolve(); await Promise.resolve(); });
    expect(host.textContent).toBe('null');
    expect(fetchSpy).toHaveBeenCalledTimes(1);

    // Unmount and remount: malformed snapshot must NOT have been cached for 5 min
    act(() => root!.unmount());
    root = null;
    renderInMist(<Probe />);
    await act(async () => { await Promise.resolve(); await Promise.resolve(); });
    expect(fetchSpy).toHaveBeenCalledTimes(2);
    expect(host.textContent).toBe('1');
  });

  it('BI1-05: QuotationsPage locks non-CNY convert tradeScope to export and blocks send/convert for archived or held customer', () => {
    const state = mocks.state!;
    const q = state.market.quotations[0];
    q.status = 'Accepted';
    q.currency = 'USD';
    q.validUntil = '2027-01-31';
    q.convertedOrderId = undefined;
    q.lines = q.lines.map(l => ({ ...l, conversion: undefined }));
    state.market.relations = [];
    mocks.route = { view: 'quotations', id: q.id, detail: 'full' };

    // Open convert dialog for USD quote: tradeScope select must only have export and be disabled
    renderInMist(<QuotationWorkbench onCreate={vi.fn()} onEdit={vi.fn()} onRevise={vi.fn()} attachments={() => null} history={() => null} />);
    const convertBtn = getByRole(host, 'button', { name: '核对并转订单' });
    act(() => { convertBtn.click(); });
    const tradeSelect = getByRole(document.body, 'combobox', { name: '贸易类型' }) as HTMLSelectElement;
    expect(tradeSelect.disabled).toBe(true);
    expect(Array.from(tradeSelect.options).map(o => o.value)).toEqual(['export']);

    // Now archive the customer relation: convert button becomes disabled with archived reason
    act(() => root!.unmount());
    root = null;
    state.market.relations = [{ customerId: q.customerId, status: 'archived' } as any];
    renderInMist(<QuotationWorkbench onCreate={vi.fn()} onEdit={vi.fn()} onRevise={vi.fn()} attachments={() => null} history={() => null} />);
    const blockedConvert = getByRole(host, 'button', { name: '核对并转订单' }) as HTMLButtonElement;
    expect(blockedConvert.disabled).toBe(true);
    expect(blockedConvert.getAttribute('title') || blockedConvert.getAttribute('aria-description') || host.textContent).toContain('客户已停用');
  });

  it('BI1-06: OrderSplitMerge filters out cross-tradeScope partners and hides actions for archived/held customer', () => {
    const state = mocks.state!;
    const base = state.orders[0] as any;
    const customerId = base.customerId || 'cust-bi1-split';
    const baseOrder = {
      ...base,
      id: 'ord-exp-1',
      code: 'SO-G-26-901',
      customerId,
      type: 'garment' as const,
      currency: 'CNY',
      tradeScope: 'export' as const,
      replacementSource: undefined,
      governance: { status: 'draft', contract: { kind: 'customer' }, rounds: [], effectiveVersion: 0 },
    };
    const sameScopePartner = { ...baseOrder, id: 'ord-exp-2', code: 'SO-G-26-902', tradeScope: 'export' as const };
    const domesticPartner = { ...baseOrder, id: 'ord-dom-1', code: 'SO-G-26-903', tradeScope: 'domestic' as const };
    state.orders = [baseOrder, sameScopePartner, domesticPartner] as any;
    state.orderLines = [
      { id: 'ln-1', orderId: 'ord-exp-1', style: 'ST-1', name: '外套', qty: 100, unit: '件', price: 50, made: 0, qc: 0 } as any,
      { id: 'ln-2', orderId: 'ord-exp-2', style: 'ST-2', name: '衬衫', qty: 80, unit: '件', price: 40, made: 0, qc: 0 } as any,
      { id: 'ln-3', orderId: 'ord-dom-1', style: 'ST-3', name: '内销款', qty: 60, unit: '件', price: 45, made: 0, qc: 0 } as any,
    ];
    state.market.relations = [{ customerId, status: 'active' } as any];

    renderInMist(<OrderSplitMerge state={state} order={baseOrder} busy={false} run={mocks.run as any} go={mocks.go} />);
    const mergeBtn = getByRole(host, 'button', { name: /合并订单/ });
    act(() => { mergeBtn.click(); });
    const select = getByRole(document.body, 'combobox', { name: '并入的订单' }) as HTMLSelectElement;
    const optionValues = Array.from(select.options).map(o => o.value);
    expect(optionValues).toContain('ord-exp-2');
    expect(optionValues).not.toContain('ord-dom-1');

    // Held customer hides OrderSplitMerge completely
    act(() => root!.unmount());
    root = null;
    state.market.relations = [{ customerId, status: 'active', hold: { reason: '逾期未付', at: '2026-12-28T00:00:00Z', by: '主管' } } as any];
    renderInMist(<OrderSplitMerge state={state} order={baseOrder} busy={false} run={mocks.run as any} go={mocks.go} />);
    expect(host.querySelector('button')).toBeNull();
  });

  it('BI1-07 & BI1-08: developmentFactoryOptions excludes held suppliers and ProductSources excludes service suppliers', () => {
    const state = mocks.state!;
    const activeFactory = { id: 'sup-ok', code: 'S-OK', name: '正常成衣厂', type: '成衣厂', capabilities: '成衣加工', status: 'active' } as any;
    const heldFactory = { id: 'sup-held', code: 'S-H', name: '冻结成衣厂', type: '成衣厂', capabilities: '成衣加工', status: 'active' } as any;
    const serviceSupplier = { id: 'sup-srv', code: 'S-SRV', name: '测试货代公司', type: '服务商', capabilities: '海运订舱', status: 'active' } as any;
    state.market.suppliers = [activeFactory, heldFactory, serviceSupplier];
    state.market.relations = [{ supplierId: 'sup-held', status: 'active', hold: { reason: '质量冻结', at: '2026-12-28T00:00:00Z', by: '主管' } } as any];

    const opts = developmentFactoryOptions(state, ['sup-held'], 'garment', '2026-12-29');
    expect(opts.find(o => o.id === 'sup-ok')).toMatchObject({ historical: false, unavailable: false });
    expect(opts.find(o => o.id === 'sup-held')).toMatchObject({ historical: true, unavailable: true });

    const product = state.market.products[0];
    product.sources = [];
    renderInMist(<ProductProfile product={product} />);
    const addBtn = getByRole(host, 'button', { name: '添加' });
    act(() => { addBtn.click(); });
    const supSelect = getByRole(document.body, 'combobox', { name: '供应商' }) as HTMLSelectElement;
    const values = Array.from(supSelect.options).map(o => o.value);
    expect(values).toContain('sup-ok');
    expect(values).not.toContain('sup-srv');
  });

  it('BI1-09: PricingPage excludes terminated orders from sourceOptions and mismatched/zero-cent trials from PricingApplyCard', () => {
    const state = mocks.state!;
    const q = state.market.quotations[0];
    q.status = 'Draft';
    q.approval = null;
    q.convertedOrderId = undefined;
    q.currency = 'USD';
    q.lines[0].unit = '件';
    const baseOrder = state.orders[0] as any;
    const liveOrder = { ...baseOrder, id: 'ord-live', code: 'SO-G-26-111', state: '执行中', governance: { status: 'approved', contract: { kind: 'customer' }, rounds: [], effectiveVersion: 1 } };
    const voidOrder = { ...baseOrder, id: 'ord-void', code: 'SO-G-26-222', state: '已作废', governance: { status: 'void', contract: { kind: 'customer' }, rounds: [], effectiveVersion: 0 } };
    const cancelOrder = { ...baseOrder, id: 'ord-cancel', code: 'SO-G-26-333', state: '已取消', governance: { status: 'cancelled', contract: { kind: 'customer' }, rounds: [], effectiveVersion: 0 } };
    state.orders = [liveOrder, voidOrder, cancelOrder] as any;
    state.platform.pricing = [
      { id: 'pr-ok', orderId: '', quotationId: q.id, lineId: q.lines[0].id, currency: 'USD', unit: '件', finalUnitPrice: 12.345, netUsdCost: 9.1, basis: 'ok', createdAt: '2026-12-29T01:00:00Z' } as any,
      { id: 'pr-bad-ccy', orderId: '', quotationId: q.id, lineId: q.lines[0].id, currency: 'EUR', unit: '件', finalUnitPrice: 12.345, netUsdCost: 9.1, basis: 'bad-ccy', createdAt: '2026-12-29T01:00:00Z' } as any,
      { id: 'pr-bad-unit', orderId: '', quotationId: q.id, lineId: q.lines[0].id, currency: 'USD', unit: '米', finalUnitPrice: 12.345, netUsdCost: 9.1, basis: 'bad-unit', createdAt: '2026-12-29T01:00:00Z' } as any,
      { id: 'pr-zero', orderId: '', quotationId: q.id, lineId: q.lines[0].id, currency: 'USD', unit: '件', finalUnitPrice: 0.004, netUsdCost: 0.003, basis: 'zero', createdAt: '2026-12-29T01:00:00Z' } as any,
    ];
    mocks.route = { view: 'pricing', section: 'calculator' };

    renderInMist(<PricingPage />);
    const sourceSelect = getByRole(host, 'combobox', { name: /关联对象|来源/ }) as HTMLSelectElement;
    const sourceVals = Array.from(sourceSelect.options).map(o => o.value);
    expect(sourceVals).toContain('o:ord-live');
    expect(sourceVals).not.toContain('o:ord-void');
    expect(sourceVals).not.toContain('o:ord-cancel');

    const applySelect = getByRole(host, 'combobox', { name: '待带回的试算' }) as HTMLSelectElement;
    const applyVals = Array.from(applySelect.options).map(o => o.value);
    expect(applyVals).toContain('pr-ok');
    expect(applyVals).not.toContain('pr-bad-ccy');
    expect(applyVals).not.toContain('pr-bad-unit');
    expect(applyVals).not.toContain('pr-zero');
  });

  it('BI1-10: RebateClaimBlock masks unfiled and filed rebate amounts when session lacks sensitive:tax_base', () => {
    const state = mocks.state!;
    const shipment = state.fulfillment.shipments[0];
    shipment.departedAt = '2026-12-20T00:00:00Z';
    const customs = {
      id: 'cus-bi1',
      code: 'DEC-2026-099',
      shipmentId: shipment.id,
      status: 'cleared' as const,
      declarationNo: '222920260000999',
      broker: '测试报关行',
      hsCode: '6201.90',
      origin: 'CN',
      tradeMode: 'FOB',
      declaredAt: '2026-12-19',
      clearedAt: '2026-12-20',
      evidence: '放行回执',
      fileIds: [],
      note: '',
    };
    state.fulfillment.customs = [customs as any];
    state.exportRebate = { rates: [{ id: 'rr-1', hsCode: '6201.90', rate: 13, effectiveFrom: '2026-01-01', note: '', createdAt: '2026-01-01T00:00:00Z', createdBy: '财务' }], claims: [] } as any;
    mocks.perms = new Set(['customs:read', 'tax:read', 'tax:write']); // intentionally NO sensitive:tax_base

    renderInMist(
      <RebateClaimBlock
        state={state}
        customs={customs as any}
        canWrite
        canApprove={false}
        locked={false}
        open={vi.fn()}
        run={mocks.run as any}
      />,
    );
    expect(host.textContent).toContain('已隐藏');
    const fileBtn = getByRole(host, 'button', { name: '登记退税申报' }) as HTMLButtonElement;
    expect(fileBtn.disabled).toBe(true);
    expect(fileBtn.getAttribute('title') || fileBtn.getAttribute('aria-description') || '').toContain('税基查看');

    // Now test filed claim without claim.taxMasked flag: still masked when session lacks sensitive:tax_base
    act(() => root!.unmount());
    root = null;
    state.exportRebate!.claims = [{
      id: 'clm-bi1',
      code: 'RB-2026-009',
      customsId: customs.id,
      declarationNo: customs.declarationNo,
      exportDate: '2026-12-20',
      status: 'filed',
      filedAt: '2026-12-25',
      batchRef: 'BATCH-9',
      note: '',
      expected: 8888.88,
      taxableTotal: 68376,
      inputTaxTotal: 8888.88,
      lines: [],
      receipts: [],
      createdAt: '2026-12-25T00:00:00Z',
      createdBy: '财务',
    } as any];
    renderInMist(
      <RebateClaimBlock
        state={state}
        customs={customs as any}
        canWrite
        canApprove={false}
        locked={false}
        open={vi.fn()}
        run={mocks.run as any}
      />,
    );
    expect(host.textContent).toContain('已隐藏');
    expect(host.textContent).not.toContain('8,888.88');
  });

  it('BI-A2 red-team: blocks sensitive combobox/select/switch mutations while preserving checked no-op toggles and English Tax Registration Number detection', async () => {
    const taxInput = document.createElement('input');
    taxInput.setAttribute('aria-label', 'Tax Registration Number');
    expect(isSensitiveGuideElement(taxInput)).toBe(true);

    const sensitiveSelect = document.createElement('select');
    sensitiveSelect.setAttribute('data-ai-sensitive', 'true');
    sensitiveSelect.innerHTML = '<option value="a">A</option><option value="b">B</option>';
    sensitiveSelect.value = 'a';
    expect(setReactControlValue(sensitiveSelect, 'b')).toBe(false);
    expect(sensitiveSelect.value).toBe('a');

    const sensitiveCheckbox = document.createElement('input');
    sensitiveCheckbox.type = 'checkbox';
    sensitiveCheckbox.setAttribute('data-ai-sensitive', 'true');
    sensitiveCheckbox.checked = true;
    // Already checked -> no-op succeeds without clicking; trying to flip -> rejected
    expect(setReactControlValue(sensitiveCheckbox, 'true')).toBe(true);
    expect(setReactControlValue(sensitiveCheckbox, 'false')).toBe(false);
    expect(sensitiveCheckbox.checked).toBe(true);

    const container = document.createElement('div');
    container.className = 'mist-root';
    container.innerHTML = '<input role="combobox" data-ai-guide="field.tax-cb" aria-label="Tax Registration Number" value="" />';
    host.appendChild(container);
    for (const el of [container, ...Array.from(container.querySelectorAll('*'))]) mockVisibleRect(el);
    const states: Array<{ status: string }> = [];
    const executor = new UiAgentExecutor({
      getRoot: () => container,
      stepDelayMs: 0,
      waitTimeoutMs: 50,
      onStateChange: s => states.push({ status: s.status }),
    });
    executor.start([{ target: 'field.tax-cb', action: 'fill', value: '91310000123456789X', title: '填税号' }]);
    await new Promise(r => setTimeout(r, 40));
    expect((container.querySelector('input') as HTMLInputElement).value).toBe('');
    expect(states.some(s => s.status === 'waiting_confirm')).toBe(true);
    executor.stop();
  });
});
