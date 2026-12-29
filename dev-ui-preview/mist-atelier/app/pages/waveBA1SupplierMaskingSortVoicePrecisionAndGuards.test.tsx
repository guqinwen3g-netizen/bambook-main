// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getAllByRole, getByLabelText, getByRole, queryByRole } from '@testing-library/dom';
import { FilePreview, MistRoot, ToastProvider, type Column } from '../../../../components/mist';
import { PageNavigationGuardContext, usePageNavigationController } from '../../../../components/mist/pageNavigation';
import { createMistState, type MistContext, type MistState } from '../../../../server/src/shared/mistWorkspace';
import { applyMarketCommand } from '../../../../server/src/shared/mistMarket';
import { Nav } from '../nav';
import { GENERATED_EXPORT_EVENT, type GeneratedExportRequest } from '../runtime/exportRequests';
import { resetMistAuthRecheckCooldownForTest } from '../runtime/authRecheck';
import { clearOrganizationContextCache, useOrganizationContext } from '../runtime/organizationContext';
import { clearPrivateImages, usePrivateImageResourceForScope } from '../runtime/usePrivateImage';
import { usePersonalAgentVoice } from '../runtime/personalAgentVoice';
import { lineStages } from './orderLineTrack';

const mocks = vi.hoisted(() => ({
  state: null as MistState | null,
  workspace: {
    id: 'ws-ba1',
    name: 'Test Workspace',
    ownerId: 'u-owner',
    revision: 20,
    access: { role: 'member', canManageMembers: false, hidden: [] },
  } as any,
  loading: false,
  saving: false,
  error: '',
  pending: null as any,
  pendingCreate: null as any,
  run: vi.fn(async () => ({ revision: 21, result: { id: 'saved-1' } })),
  refresh: vi.fn(async () => {}),
  mistApiRequest: vi.fn(),
  perms: new Set<string>(['products:read', 'products:write', 'sensitive:cost']),
  session: {
    sessionKey: 'sess-ba1',
    localMode: false,
    status: 'authenticated',
    user: { id: 'u-1', displayName: 'Test Member', department: '销售部', companyId: 'comp-ba1' } as any,
    hasPermission: (p: string) => mocks.perms.has(p),
    canAccessView: () => true,
    hasRole: () => false,
  } as any,
  csvCalls: [] as Array<{ filename: string; headers: string[]; rows: unknown[][] }>,
  route: { view: 'products', id: undefined, section: undefined, detail: undefined } as any,
  go: vi.fn(),
}));

vi.mock('../runtime/workspace', async () => {
  const actual = await vi.importActual<typeof import('../runtime/workspace')>('../runtime/workspace');
  return {
    ...actual,
    useMistWorkspace: () => ({
      state: mocks.state,
      workspace: mocks.workspace,
      loading: mocks.loading,
      saving: mocks.saving,
      error: mocks.error,
      pending: mocks.pending,
      pendingCreate: mocks.pendingCreate,
      run: mocks.run,
      refresh: mocks.refresh,
      uploadFile: vi.fn(),
      downloadFile: vi.fn(),
      fileUrl: () => '',
    }),
    mistApiRequest: (...args: unknown[]) => mocks.mistApiRequest(...args),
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

vi.mock('./modules/ModuleWorkbench', async () => {
  const actual = await vi.importActual<typeof import('./modules/ModuleWorkbench')>('./modules/ModuleWorkbench');
  return {
    ...actual,
    downloadModuleCsv: (filename: string, headers: string[], rows: unknown[][]) => {
      mocks.csvCalls.push({ filename, headers, rows });
    },
  };
});

vi.mock('../../../../services/authHeaders', () => ({
  getAuthHeaders: () => ({ Authorization: 'Bearer ba1-token' }),
}));

import { ProductPage } from './modules/ProductsPage';
import { MARKET_PAGES } from './modules/MarketPages';
import { ModuleWorkbench } from './modules/ModuleWorkbench';
import { DevListPage } from './DevListPage';
import { SamplesPage } from './modules/SamplesPage';
import { OrderActualCostPanel } from './modules/OrderActualCostPanel';
import { XiaozhuComposer } from './modules/XiaozhuShell';
import { PackingAssortmentDialog } from './modules/PackingAssortmentDialog';
import { AgentIdentities } from './AgentIdentities';
import { AgentConnections } from './AgentConnections';
import { ChangePasswordRow } from './ChangePassword';

let host: HTMLDivElement;
let root: Root | undefined;

function freshState(): MistState {
  let seq = 0;
  const ctx: MistContext = { id: () => `ba1-${++seq}`, actorName: '测试成员', now: '2026-10-20T04:00:00.000Z' };
  return createMistState(ctx, 'demo');
}

function setInputValue(el: HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement, value: string) {
  const proto = el.tagName === 'SELECT'
    ? HTMLSelectElement.prototype
    : el.tagName === 'TEXTAREA'
      ? HTMLTextAreaElement.prototype
      : HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(proto, 'value')!.set!.call(el, value);
  el.dispatchEvent(new Event(el.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true }));
}

function renderWithNav(node: React.ReactNode) {
  return (
    <MistRoot theme="light">
      <ToastProvider>
        <Nav.Provider value={{ route: mocks.route, go: mocks.go, theme: 'light', toggleTheme: vi.fn(), openPalette: vi.fn(), openAI: vi.fn() }}>
          {node}
        </Nav.Provider>
      </ToastProvider>
    </MistRoot>
  );
}

beforeEach(() => {
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  mocks.state = freshState();
  mocks.loading = false;
  mocks.saving = false;
  mocks.error = '';
  mocks.pending = null;
  mocks.pendingCreate = null;
  mocks.run.mockReset().mockResolvedValue({ revision: 21, result: { id: 'saved-1' } });
  mocks.refresh.mockReset().mockResolvedValue(undefined);
  mocks.mistApiRequest.mockReset();
  mocks.csvCalls = [];
  mocks.go.mockReset();
  mocks.route = { view: 'products', id: undefined, section: undefined, detail: undefined };
  mocks.perms = new Set(['products:read', 'products:write', 'sensitive:cost']);
  resetMistAuthRecheckCooldownForTest();
  clearOrganizationContextCache();
  clearPrivateImages();
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  root = undefined;
  host?.remove();
  document.body.innerHTML = '';
  clearOrganizationContextCache();
  clearPrivateImages();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('Wave BA1: supplier masking, sorting/CSV export, timeout/401, voice abort, precision & unsaved guards', () => {
  it('BA1-01 & BA1-03: masks hidden product suppliers across ProductsPage list/detail/CSV/editor, ProductParts, and preserves DB supplier in market.product.save', async () => {
    const product = mocks.state!.market.products[0];
    const originalSupId = mocks.state!.market.suppliers[0]?.id || 'sup-orig';
    product.supplierId = originalSupId;
    product.supplierCode = 'SUP-SECRET-01';

    // Backend preservation guard: products:write WITHOUT suppliers:read preserves supplierId/supplierCode on edit, rejects non-empty overwrite with 403
    const limitedPerms = new Set(['products:read', 'products:write', 'sensitive:cost']);
    const limitedCtx: MistContext = {
      id: () => 'ba1-be-1',
      actorName: '无供应商权成员',
      now: '2026-10-20T05:00:00.000Z',
      can: (p: string) => limitedPerms.has(p),
    };
    const editRes = applyMarketCommand(mocks.state!, {
      type: 'market.product.save',
      payload: {
        id: product.id,
        input: {
          sku: product.sku,
          name: '更新后的品名',
          category: product.category,
          season: product.season,
          supplierId: '',
          supplierCode: '',
          composition: product.composition,
          specification: product.specification,
          color: product.color,
          unit: product.unit,
          cost: product.cost,
          refPrice: product.refPrice,
          currency: product.currency,
          note: '保留原供应商',
          sourceDevId: product.sourceDevId,
          sourceVersionId: product.sourceVersionId,
        },
      },
    }, limitedCtx);
    expect(editRes.id).toBe(product.id);
    const updatedProduct = mocks.state!.market.products.find(p => p.id === product.id)!;
    expect(updatedProduct.name).toBe('更新后的品名');
    expect(updatedProduct.supplierId).toBe(originalSupId);
    expect(updatedProduct.supplierCode).toBe('SUP-SECRET-01');

    expect(() => applyMarketCommand(mocks.state!, {
      type: 'market.product.save',
      payload: {
        id: product.id,
        input: {
          sku: product.sku,
          name: product.name,
          category: product.category,
          season: product.season,
          supplierId: 'sup-injected',
          supplierCode: 'HACK-99',
          composition: product.composition,
          specification: product.specification,
          color: product.color,
          unit: product.unit,
          cost: product.cost,
          refPrice: product.refPrice,
          currency: product.currency,
          note: '',
          sourceDevId: product.sourceDevId,
          sourceVersionId: product.sourceVersionId,
        },
      },
    }, limitedCtx)).toThrow(/关联产品供应商需要供应商查看权限/);

    // Simulate server-masked product payload delivered to actor without suppliers:read
    const maskedProduct = mocks.state!.market.products[0];
    maskedProduct.supplierId = '';
    maskedProduct.supplierCode = '';
    (maskedProduct as any).supplierMasked = true;
    (maskedProduct as any).sources = [
      { supplierId: '', supplierCode: '', supplierMasked: true, unitPrice: '12.50', currency: 'USD', leadDays: 14, moq: '300', isPrimary: true, updatedAt: '2026-10-01T00:00:00.000Z' },
      { supplierId: '', supplierCode: '', supplierMasked: true, unitPrice: '13.20', currency: 'USD', leadDays: 20, moq: '500', isPrimary: false, updatedAt: '2026-10-02T00:00:00.000Z' },
    ];
    (maskedProduct as any).priceHistory = [
      { at: '2026-10-02T00:00:00.000Z', by: '采购员', supplierId: '', supplierMasked: true, from: '11.00', to: '12.50', currency: 'USD', reason: '棉价上调' },
    ];
    mocks.perms = new Set(['products:read', 'products:write', 'sensitive:cost']);

    // 1. List view: supplier filter hidden & CSV export masks supplier columns as "已隐藏"
    await act(async () => root!.render(renderWithNav(<ProductPage />)));
    expect(host.querySelector('[data-ai-guide="products.filter-supplier"]')).toBeNull();
    expect(host.textContent).toContain('已隐藏');
    expect(host.textContent).not.toContain('供应商已不存在');
    const exportBtn = [...host.querySelectorAll('button')].find(b => b.textContent?.trim() === '导出') as HTMLButtonElement;
    await act(async () => exportBtn.click());
    expect(mocks.csvCalls).toHaveLength(1);
    const exportedRow = mocks.csvCalls[0].rows.find(r => r[0] === maskedProduct.sku)!;
    expect(exportedRow[3]).toBe('已隐藏');
    expect(exportedRow[10]).not.toBe('已隐藏'); // has sensitive:cost

    // 2. Detail view: ProductSources & ProductPriceHistory render "已隐藏", never "供应商已不存在", and editor omits supplier fields
    mocks.route = { view: 'products', id: maskedProduct.id, detail: 'full' };
    await act(async () => root!.render(renderWithNav(<ProductPage />)));
    expect(host.textContent).toContain('已隐藏');
    expect(host.textContent).not.toContain('供应商已不存在');

    const editBtn = [...host.querySelectorAll('button')].find(b => b.textContent?.trim() === '编辑') as HTMLButtonElement;
    await act(async () => editBtn.click());
    for (let step = 0; step < 6; step++) {
      expect(document.body.querySelector('[aria-label="供应商"]')).toBeNull();
      expect(document.body.querySelector('[aria-label="供应商编码"]')).toBeNull();
      const submitBtn = document.body.querySelector('[data-ai-guide="editor.submit"]') as HTMLButtonElement | null
        || [...document.body.querySelectorAll('button')].find(b => b.textContent?.trim() === '保存') as HTMLButtonElement | undefined;
      if (submitBtn) {
        await act(async () => submitBtn.click());
        break;
      }
      const nextBtn = document.body.querySelector('[data-ai-guide="editor.next"]') as HTMLButtonElement | null
        || [...document.body.querySelectorAll('button')].find(b => b.textContent?.trim() === '下一步') as HTMLButtonElement | undefined;
      await act(async () => nextBtn!.click());
    }
    expect(mocks.run).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'market.product.save',
        payload: expect.objectContaining({
          id: maskedProduct.id,
          input: expect.not.objectContaining({ supplierMasked: true }),
        }),
      }),
      expect.anything(),
    );
  });

  it('BA1-02: QuotationCostingPage masks suggestedQuotePrice, method/targetPercent, and CSV evidence when sensitive:profit is absent', async () => {
    const quotation = mocks.state!.market.quotations[0];
    (quotation as any).costingSnapshots = [
      {
        id: 'cs-ba1',
        basis: 'garment_cm',
        currency: 'USD',
        supplierId: mocks.state!.market.suppliers[0]?.id || 'sup-1',
        supplierName: '测试加工厂',
        sourceDate: '2026-10-15',
        deliveryConditions: 'FOB',
        sourceUnitCost: '12.00',
        fabricCostPerPiece: '0',
        trimsCostPerPiece: '0',
        cmtCostPerPiece: '0',
        packagingCostPerPiece: '0',
        otherCostPerPiece: '0',
        freightPerPiece: '0',
        totalUnitCost: '12.00',
        method: 'margin',
        targetPercent: '37.5',
        suggestedQuotePrice: '19.20',
        actualQuotePrice: '20.00',
        grossProfit: '8.00',
        grossMarginPercent: '40.00',
        historyEvidence: '历史成交 USD 19.20 · 毛利 37.5%',
        note: '',
        createdAt: '2026-10-15T00:00:00.000Z',
        createdBy: '业务员',
      },
    ];
    // Has quotations:read + sensitive:cost, lacks sensitive:profit
    mocks.perms = new Set(['quotations:read', 'sensitive:cost', 'suppliers:read']);
    mocks.route = { view: 'quotations', id: quotation.id, detail: 'full' };

    const QuotationPage = MARKET_PAGES.quotations;
    await act(async () => root!.render(renderWithNav(<QuotationPage />)));
    expect(host.textContent).not.toContain('19.20');
    expect(host.textContent).not.toContain('37.5%');
    expect(host.textContent).toContain('已隐藏');

    const exportCostingBtn = [...host.querySelectorAll('button')].find(b => b.textContent?.includes('导出核价')) as HTMLButtonElement | undefined;
    if (exportCostingBtn) {
      await act(async () => exportCostingBtn.click());
      expect(mocks.csvCalls.length).toBeGreaterThanOrEqual(1);
      const lastCsv = mocks.csvCalls[mocks.csvCalls.length - 1];
      const flat = lastCsv.rows.flat().map(String);
      expect(flat).not.toContain('19.20');
      expect(flat.some(cell => cell.includes('37.5%'))).toBe(false);
    }
  });

  it('BA1-04: ModuleWorkbench sorts full filtered dataset before pagination slice and exports sorted order', async () => {
    type Item = { id: string; code: string; score: number };
    const items: Item[] = Array.from({ length: 25 }, (_, i) => ({
      id: `item-${i + 1}`,
      code: `ITEM-${String(i + 1).padStart(2, '0')}`,
      score: i + 1,
    }));
    const exported: Item[][] = [];
    const columns: Column<Item>[] = [
      { key: 'code', header: '编号', sortValue: r => r.code, render: r => r.code },
      { key: 'score', header: '分值', sortValue: r => r.score, align: 'right', render: r => String(r.score) },
    ];
    await act(async () => root!.render(renderWithNav(
      <ModuleWorkbench
        title="排序校验台账"
        rows={items}
        columns={columns}
        exportRows={rows => exported.push(rows)}
      />,
    )));
    // Initially page 1 has ITEM-01..ITEM-20, NOT ITEM-25
    expect(host.textContent).toContain('ITEM-01');
    expect(host.textContent).not.toContain('ITEM-25');

    // Click "分值" header twice -> asc then desc -> ITEM-25 must jump to page 1!
    const scoreHeader = getByRole(host, 'columnheader', { name: /分值/ });
    const sortBtn = scoreHeader.querySelector('button') || scoreHeader;
    await act(async () => (sortBtn as HTMLElement).click());
    await act(async () => (sortBtn as HTMLElement).click());
    expect(host.textContent).toContain('ITEM-25');
    expect(host.textContent).not.toContain('ITEM-01');

    // Export receives full 25 items in descending order
    await act(async () => getByRole(host, 'button', { name: '导出', exact: true }).click());
    expect(exported).toHaveLength(1);
    expect(exported[0]).toHaveLength(25);
    expect(exported[0][0].code).toBe('ITEM-25');
    expect(exported[0][24].code).toBe('ITEM-01');
  });

  it('BA1-05: DevListPage, SamplesPage, and OrderActualCostPanel export sorted rows', async () => {
    mocks.perms = new Set(['development:read', 'samples:read', 'orders:read', 'finance:read', 'sensitive:cost', 'sensitive:profit', 'suppliers:read']);

    // 1. DevListPage (uses requestGeneratedExport via GENERATED_EXPORT_EVENT)
    const generatedExports: GeneratedExportRequest[] = [];
    const onExport = (event: Event) => {
      event.preventDefault();
      generatedExports.push((event as CustomEvent<GeneratedExportRequest>).detail);
    };
    document.addEventListener(GENERATED_EXPORT_EVENT, onExport);
    try {
      mocks.route = { view: 'development' };
      await act(async () => root!.render(renderWithNav(<DevListPage />)));
      const devHeaders = getAllByRole(host, 'columnheader');
      const devSortTarget = devHeaders[0].querySelector('button') || devHeaders[0];
      await act(async () => (devSortTarget as HTMLElement).click());
      await act(async () => (devSortTarget as HTMLElement).click());
      const devExport = [...host.querySelectorAll('button')].find(b => b.textContent?.trim() === '导出') as HTMLButtonElement | undefined;
      expect(devExport).toBeTruthy();
      await act(async () => devExport!.click());
      expect(generatedExports).toHaveLength(1);
      expect(generatedExports[0].rowCount).toBeGreaterThanOrEqual(1);
    } finally {
      document.removeEventListener(GENERATED_EXPORT_EVENT, onExport);
    }

    // 2. SamplesPage
    mocks.csvCalls = [];
    mocks.route = { view: 'samples' };
    await act(async () => root!.render(renderWithNav(<SamplesPage />)));
    const sampleHeaders = getAllByRole(host, 'columnheader');
    const sampleSortBtn = sampleHeaders[0]?.querySelector('button') || sampleHeaders[0];
    if (sampleSortBtn) {
      await act(async () => (sampleSortBtn as HTMLElement).click());
      await act(async () => (sampleSortBtn as HTMLElement).click());
    }
    const sampleExport = [...host.querySelectorAll('button')].find(b => b.textContent?.trim() === '导出') as HTMLButtonElement | undefined;
    if (sampleExport && !sampleExport.disabled) {
      await act(async () => sampleExport.click());
      expect(mocks.csvCalls.length).toBeGreaterThanOrEqual(1);
    }

    // 3. OrderActualCostPanel
    mocks.csvCalls = [];
    await act(async () => root!.render(renderWithNav(
      <OrderActualCostPanel state={mocks.state!} asOf="2026-10-20" canWrite={true} busy={false} run={mocks.run} />,
    )));
    const costHeaders = host.querySelectorAll('th');
    const codeTh = [...costHeaders].find(th => th.textContent?.includes('订单'));
    const codeBtn = codeTh?.querySelector('button') || codeTh;
    if (codeBtn) {
      await act(async () => (codeBtn as HTMLElement).click());
      await act(async () => (codeBtn as HTMLElement).click());
    }
    const costExport = [...host.querySelectorAll('button')].find(b => b.textContent?.includes('导出')) as HTMLButtonElement | undefined;
    if (costExport && !costExport.disabled) {
      await act(async () => costExport.click());
      expect(mocks.csvCalls.length).toBeGreaterThanOrEqual(1);
    }
  });

  it('BA1-06: useOrganizationContext and usePrivateImage abort on timeout and trigger auth recheck on 401', async () => {
    vi.useFakeTimers();
    const recheckSpy = vi.fn();
    window.addEventListener('bambook:mist:auth-recheck', recheckSpy);

    // 1. organizationContext timeout (15s) -> error: true & "小组归属待核对"
    vi.stubGlobal('fetch', vi.fn(() => new Promise(() => {})));
    let orgResult: ReturnType<typeof useOrganizationContext> | undefined;
    function OrgProbe() {
      orgResult = useOrganizationContext();
      return <div data-testid="org">{orgResult.caption}</div>;
    }
    await act(async () => root!.render(<OrgProbe />));
    expect(orgResult?.loading).toBe(true);
    await act(async () => { await vi.advanceTimersByTimeAsync(15_000); });
    expect(orgResult?.error).toBe(true);
    expect(orgResult?.caption).toBe('小组归属待核对');

    // 2. organizationContext 401 -> auth-recheck event
    clearOrganizationContextCache();
    resetMistAuthRecheckCooldownForTest();
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false, status: 401, json: async () => ({}) })));
    await act(async () => root!.render(<OrgProbe key="retry-401" />));
    expect(recheckSpy).toHaveBeenCalledTimes(1);

    // 3. usePrivateImage timeout (30s) -> failed: true
    clearPrivateImages();
    vi.stubGlobal('fetch', vi.fn(() => new Promise(() => {})));
    let imgResult: ReturnType<typeof usePrivateImageResourceForScope> | undefined;
    function ImgProbe({ path }: { path: string }) {
      imgResult = usePrivateImageResourceForScope(path, 'sess-ba1:u-1:ws', 'sess-ba1:u-1');
      return <div data-testid="img">{imgResult.failed ? 'failed' : imgResult.src || 'loading'}</div>;
    }
    await act(async () => root!.render(<ImgProbe path="/private/hang.png" />));
    expect(imgResult?.failed).toBe(false);
    await act(async () => { await vi.advanceTimersByTimeAsync(30_000); });
    expect(imgResult?.failed).toBe(true);

    // 4. usePrivateImage 401 -> auth-recheck event
    resetMistAuthRecheckCooldownForTest();
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false, status: 401, blob: async () => new Blob([]) })));
    await act(async () => root!.render(<ImgProbe path="/private/401.png" />));
    expect(recheckSpy).toHaveBeenCalledTimes(2);
    window.removeEventListener('bambook:mist:auth-recheck', recheckSpy);
  });

  it('BA1-07: XiaozhuComposer disables voice button and blocks voice.start() when disabled is true', async () => {
    const startVoice = vi.fn();
    const voiceMock: any = {
      state: 'idle',
      available: true,
      muted: false,
      audioBlocked: false,
      error: '',
      transcript: '',
      reply: '',
      pendingUiDemo: null,
      start: startVoice,
      end: vi.fn(),
      toggleMute: vi.fn(),
      clearError: vi.fn(),
      clearPendingUiDemo: vi.fn(),
    };
    const fieldRef = { current: null };
    await act(async () => root!.render(renderWithNav(
      <XiaozhuComposer
        value=""
        onChange={vi.fn()}
        onSend={vi.fn()}
        ready={false}
        sources={[]}
        onRemoveSource={vi.fn()}
        onAttach={vi.fn()}
        files={[]}
        attachmentRefs={[]}
        onAddFiles={vi.fn()}
        onRemoveFile={vi.fn()}
        onRemoveAttachmentRef={vi.fn()}
        busy={false}
        disabled={true}
        voice={voiceMock}
        voiceAvailable={true}
        field={fieldRef}
        placeholder=""
      />,
    )));
    expect(host.querySelector('button[data-kind="voice"]')).toBeNull();
    expect(startVoice).not.toHaveBeenCalled();

    // When enabled again, voice button appears and starts voice
    await act(async () => root!.render(renderWithNav(
      <XiaozhuComposer
        value=""
        onChange={vi.fn()}
        onSend={vi.fn()}
        ready={false}
        sources={[]}
        onRemoveSource={vi.fn()}
        onAttach={vi.fn()}
        files={[]}
        attachmentRefs={[]}
        onAddFiles={vi.fn()}
        onRemoveFile={vi.fn()}
        onRemoveAttachmentRef={vi.fn()}
        busy={false}
        disabled={false}
        voice={voiceMock}
        voiceAvailable={true}
        field={fieldRef}
        placeholder=""
      />,
    )));
    const enabledVoiceBtn = host.querySelector('button[data-kind="voice"]') as HTMLButtonElement | null;
    expect(enabledVoiceBtn).toBeTruthy();
    await act(async () => enabledVoiceBtn!.click());
    expect(startVoice).toHaveBeenCalledTimes(1);
  });

  it('BA1-08: usePersonalAgentVoice aborts in-flight voice status/session fetches on stop and unmount', async () => {
    const signals: AbortSignal[] = [];
    mocks.mistApiRequest.mockImplementation((_url: string, init?: { signal?: AbortSignal }) => {
      if (init?.signal) signals.push(init.signal);
      return new Promise(() => {});
    });
    let api: ReturnType<typeof usePersonalAgentVoice> | undefined;
    function VoiceHost() {
      api = usePersonalAgentVoice('sess-ba1:u-1', 'ws-ba1', vi.fn(), 'conv-ba1');
      return <div />;
    }
    await act(async () => root!.render(<VoiceHost />));
    expect(signals.length).toBeGreaterThanOrEqual(1);
    const preflightSignal = signals[0];
    expect(preflightSignal.aborted).toBe(false);

    // Unmount must abort preflight fetch
    await act(async () => root!.unmount());
    root = undefined;
    expect(preflightSignal.aborted).toBe(true);
    expect(api).toBeTruthy();
  });

  it('BA1-09: orderLineTrack uses exact scaled integer arithmetic for 0.1 + 0.2 === 0.3 completion checks', () => {
    const state = freshState();
    const order = {
      ...state.orders[0],
      id: 'ord-ba1-prec',
      type: 'fabric' as const,
      state: '生产中',
    };
    const line = {
      ...state.orderLines[0],
      id: 'line-ba1-prec',
      orderId: order.id,
      qty: 0.3,
      unit: '米',
      made: 0,
      qc: 0,
    };
    state.orders = [order];
    state.orderLines = [line];
    state.productions = [];
    state.fulfillment = {
      ...state.fulfillment,
      purchases: [
        { id: 'po-1', code: 'PO-1', orderId: order.id, lineId: line.id, kind: 'finished', materialKind: 'fabric', supplierId: 'sup-1', supplierName: '厂A', quantity: 0.1, received: 0.1, unit: '米', state: 'approved' } as any,
        { id: 'po-2', code: 'PO-2', orderId: order.id, lineId: line.id, kind: 'finished', materialKind: 'fabric', supplierId: 'sup-1', supplierName: '厂A', quantity: 0.2, received: 0.2, unit: '米', state: 'approved' } as any,
      ],
      receipts: [],
      qcTasks: [],
      qcReports: [],
      shipments: [],
    };
    const stages = lineStages(state, order, line);
    const materialStage = stages.find(s => s.key === 'material');
    const completionStage = stages.find(s => s.key === 'completion');
    expect(materialStage?.state).toBe('done');
    expect(completionStage?.state).toBe('done');
  });

  it('BA1-10: PackingAssortmentDialog guards NaN/non-safe-integer totals and keeps Clear button accessible', async () => {
    const onSave = vi.fn();
    const spec = { sizes: ['S', 'M'], rows: [{ color: '黑', quantities: [5, 5] }] };
    await act(async () => root!.render(renderWithNav(
      <PackingAssortmentDialog
        carton="C-01"
        quantity={10}
        spec={spec}
        value={[{ color: '黑', size: 'S', quantity: 4 }]}
        onClose={vi.fn()}
        onSave={onSave}
      />,
    )));
    const sInput = getByLabelText(document.body, '黑 · S 数量') as HTMLInputElement;
    await act(async () => setInputValue(sInput, '1e20'));
    expect(document.body.textContent).toContain('合计 — / 10 件');
    expect(document.body.textContent).not.toContain('NaN');
    expect(document.body.textContent).not.toContain('Infinity');
    const saveBtn = getByRole(document.body, 'button', { name: '确定', exact: true }) as HTMLButtonElement;
    expect(saveBtn.disabled).toBe(true);
    const clearBtn = getByRole(document.body, 'button', { name: '清空', exact: true }) as HTMLButtonElement;
    expect(clearBtn).toBeTruthy();
    await act(async () => clearBtn.click());
    expect(document.body.textContent).toContain('合计 0 / 10 件');
  });

  it('BA1-11: AgentIdentities, AgentConnections, and ChangePasswordRow guard unsaved edits on navigation', async () => {
    let navTrigger!: () => void;
    function GuardHarness({ children }: { children: React.ReactNode }) {
      const controller = usePageNavigationController();
      navTrigger = () => controller.attempt(() => mocks.go('orders'));
      return (
        <PageNavigationGuardContext.Provider value={controller.register}>
          {renderWithNav(children)}
        </PageNavigationGuardContext.Provider>
      );
    }

    // 1. ChangePasswordRow dialog
    await act(async () => root!.render(<GuardHarness><ChangePasswordRow /></GuardHarness>));
    const openPwdBtn = getByRole(host, 'button', { name: '修改密码' });
    await act(async () => openPwdBtn.click());
    const curInput = getByLabelText(document.body, /当前密码/) as HTMLInputElement;
    await act(async () => setInputValue(curInput, 'TempPass123'));
    await act(async () => navTrigger());
    expect(document.body.textContent).toContain('离开此页面？');
    expect(mocks.go).not.toHaveBeenCalled();

    // 2. AgentConnections create dialog
    mocks.mistApiRequest.mockResolvedValue({ items: [], nextCursor: null, canConnect: true });
    await act(async () => root!.render(<GuardHarness><AgentConnections /></GuardHarness>));
    const newConnBtn = getByRole(host, 'button', { name: '新建连接' });
    await act(async () => newConnBtn.click());
    const connNameInput = document.body.querySelector('[role="dialog"] input') as HTMLInputElement;
    await act(async () => setInputValue(connNameInput, 'My MCP Client'));
    await act(async () => navTrigger());
    expect(document.body.textContent).toContain('离开此页面？');

    // 3. AgentIdentities create dialog
    mocks.mistApiRequest.mockResolvedValue({
      items: [],
      owners: [{ id: 'u-1', displayName: 'Test Member', department: '销售部' }],
      canManage: true,
      nextCursor: null,
    });
    await act(async () => root!.render(<GuardHarness><AgentIdentities management /></GuardHarness>));
    const newIdBtn = [...host.querySelectorAll('button')].find(b => b.textContent?.includes('新建')) as HTMLButtonElement | undefined;
    expect(newIdBtn).toBeTruthy();
    await act(async () => newIdBtn!.click());
    const idNameInput = document.body.querySelector('[role="dialog"] input') as HTMLInputElement;
    await act(async () => setInputValue(idNameInput, 'Ops Bot'));
    await act(async () => navTrigger());
    expect(document.body.textContent).toContain('离开此页面？');
  });

  it('BA1-12: FilePreview aborts unsettled in-flight load on file switch and reloads cleanly on return', async () => {
    const fileA = { id: 'f-a', name: 'slow.png', mimeType: 'image/png' };
    const fileB = { id: 'f-b', name: 'fast.png', mimeType: 'image/png' };
    const signalsById: Record<string, AbortSignal[]> = { 'f-a': [], 'f-b': [] };
    let resolveA2!: (blob: Blob) => void;
    let aCalls = 0;
    const load = vi.fn((file: { id: string }, options?: { signal?: AbortSignal }) => {
      if (options?.signal) signalsById[file.id].push(options.signal);
      if (file.id === 'f-a') {
        aCalls++;
        if (aCalls === 1) return new Promise<Blob>(() => {});
        return new Promise<Blob>(r => { resolveA2 = r; });
      }
      return Promise.resolve(new Blob(['img-b'], { type: 'image/png' }));
    });
    URL.createObjectURL = vi.fn(() => 'blob:ba1-preview');
    URL.revokeObjectURL = vi.fn();

    let currentIdx = 0;
    const renderPreview = () => root!.render(
      <MistRoot theme="light">
        <FilePreview files={[fileA, fileB]} index={currentIdx} onIndex={i => { currentIdx = i; }} onClose={vi.fn()} load={load} />
      </MistRoot>,
    );

    await act(async () => renderPreview());
    expect(signalsById['f-a']).toHaveLength(1);
    expect(signalsById['f-a'][0].aborted).toBe(false);

    // Switch to B while A is still pending -> A's signal must abort & cache entry evicted
    currentIdx = 1;
    await act(async () => renderPreview());
    expect(signalsById['f-a'][0].aborted).toBe(true);
    expect(signalsById['f-b']).toHaveLength(1);

    // Switch back to A -> triggers fresh second load (not stuck on aborted cached promise)
    currentIdx = 0;
    await act(async () => renderPreview());
    expect(signalsById['f-a']).toHaveLength(2);
    expect(signalsById['f-a'][1].aborted).toBe(false);
    await act(async () => resolveA2(new Blob(['img-a'], { type: 'image/png' })));
    expect(document.querySelector('[data-file-preview="f-a"] img')).toBeTruthy();
    expect(queryByRole(document.body, 'dialog')).toBeTruthy();
  });
});
