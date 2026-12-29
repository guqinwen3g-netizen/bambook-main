// @vitest-environment jsdom
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { fireEvent } from '@testing-library/dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Home } from 'lucide-react';
import {
  AiGuideOverlay,
  MistRoot,
  Select,
  ToastProvider,
} from '../../../../components/mist';
import { DateInput } from '../../../../components/mist/DateInput';
import { MistSidebarPresentation } from '../../../../components/mist/shell';
import { PageNavigationGuardContext, runPageNavigationGuards, type PageNavigationGuard } from '../../../../components/mist/pageNavigation';
import { createMistState } from '../../../../server/src/shared/mistWorkspace';
import { GENERATED_EXPORT_EVENT, type GeneratedExportRequest } from '../runtime/exportRequests';
import { Nav } from '../nav';
import { scanVisibleGuideTargets } from '../runtime/aiGuide';

const mocks = vi.hoisted(() => ({
  perms: new Set<string>(['*']),
  sessionKey: 'sess-ax1',
  userId: 'u-ax1',
  state: null as any,
  saving: false,
  pending: null as any,
  pendingCreate: null as any,
  workspaceId: 'ws-ax1',
  revision: 5,
  run: vi.fn(async () => ({ revision: 6, result: { id: 'ok-1' } })),
  downloadModuleCsv: vi.fn(),
  downloadMistCsv: vi.fn(),
  createStaff: vi.fn(),
  staff: vi.fn(),
  settings: vi.fn(),
}));

vi.mock('../runtime/auth', () => ({
  useMistSession: () => ({
    status: 'authenticated',
    sessionKey: mocks.sessionKey,
    user: { id: mocks.userId, displayName: 'AX1 Tester', roles: ['owner'], platformRole: 'platform_admin' },
    hasPermission: (scope: string) => mocks.perms.has('*') || mocks.perms.has(scope),
    canAccessView: () => true,
  }),
  useOptionalMistSession: () => ({
    status: 'authenticated',
    sessionKey: mocks.sessionKey,
    user: { id: mocks.userId, displayName: 'AX1 Tester', roles: ['owner'], platformRole: 'platform_admin' },
    hasPermission: (scope: string) => mocks.perms.has('*') || mocks.perms.has(scope),
    canAccessView: () => true,
  }),
}));

vi.mock('../runtime/workspace', () => {
  const hook = () => ({
    state: mocks.state,
    workspace: { id: mocks.workspaceId, revision: mocks.revision },
    loading: false,
    saving: mocks.saving,
    error: '',
    pending: mocks.pending,
    pendingCreate: mocks.pendingCreate,
    run: mocks.run,
    refresh: vi.fn(),
    recover: vi.fn(),
    dismissError: vi.fn(),
    commandRecovery: null,
  });
  return {
    useMistWorkspace: hook,
    useOptionalMistWorkspace: hook,
  };
});

vi.mock('../runtime/platformAdmin', () => ({
  platformAdminApi: {
    settings: (...args: unknown[]) => mocks.settings(...args),
    staff: (...args: unknown[]) => mocks.staff(...args),
    createStaff: (...args: unknown[]) => mocks.createStaff(...args),
    updateStaff: vi.fn(),
    resendStaff: vi.fn(),
    audit: vi.fn(async () => ({ logs: [], total: 0 })),
  },
}));

vi.mock('./modules/platformShared', async () => {
  const actual = await vi.importActual<typeof import('./modules/platformShared')>('./modules/platformShared');
  return {
    ...actual,
    downloadModuleCsv: (...args: unknown[]) => mocks.downloadModuleCsv(...args),
  };
});

vi.mock('../runtime/mistCsv', async () => {
  const actual = await vi.importActual<typeof import('../runtime/mistCsv')>('../runtime/mistCsv');
  return {
    ...actual,
    downloadMistCsv: (...args: unknown[]) => mocks.downloadMistCsv(...args),
  };
});

import { ProductProfile } from './modules/ProductParts';
import { BomPage } from './modules/BomPage';
import { FinancePayables } from './FinancePayables';
import { PackingRangeDialog } from './modules/PackingRangeDialog';
import { PlatformVoicePanel } from './modules/PlatformVoicePanel';
import { PlatformSettingsPage } from './PlatformSettingsPage';
import { PlatformAiProvidersPanel } from './modules/PlatformAiProviders';
import { bankMoney, fxUnallocatedMinor } from './FinanceBankAccounts';
import { OrderActualCostPanel } from './modules/OrderActualCostPanel';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

function baseState() {
  let seq = 0;
  return createMistState({ id: () => `ax1-${++seq}`, now: '2026-10-15T08:00:00.000Z', actorName: 'Tester', actorId: 'u-ax1' }, 'empty');
}

describe('Wave AX1: discardPending recovery, sensitive guide masking, defense-in-depth perms, locks, overlays & scripts', () => {
  let host: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
    mocks.perms = new Set(['*']);
    mocks.state = baseState();
    mocks.saving = false;
    mocks.pending = null;
    mocks.pendingCreate = null;
    mocks.run.mockClear();
    mocks.downloadModuleCsv.mockClear();
    mocks.downloadMistCsv.mockClear();
    mocks.createStaff.mockReset();
    mocks.staff.mockReset();
    mocks.settings.mockReset();
  });

  afterEach(async () => {
    await act(async () => { root.unmount(); });
    host.remove();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('AX1-02: aiGuide never captures currentValue for bank accounts, SWIFT/BIC, taxId or [data-ai-sensitive="true"] controls', () => {
    const box = document.createElement('div');
    box.className = 'mist-root';
    box.innerHTML = `
      <input data-ai-guide="f.bank" aria-label="银行账号" value="6222021001123456789" />
      <input data-ai-guide="f.swift" name="swift" aria-label="SWIFT" value="ICBKCNBJSHG" />
      <input data-ai-guide="f.acct" name="accountNo" value="9988776655443322" />
      <input data-ai-guide="f.tax" data-profile-field="taxId" value="91310000MA1FL0000X" />
      <input data-ai-guide="f.sens" data-ai-sensitive="true" aria-label="备注" value="PRIVATE-VAL-999" />
      <input data-ai-guide="f.normal" aria-label="客户简称" value="Nordic Buyer" />
    `;
    document.body.appendChild(box);
    box.querySelectorAll('input').forEach(el => {
      Object.defineProperty(el, 'getBoundingClientRect', {
        value: () => ({ left: 10, top: 10, width: 120, height: 32, right: 130, bottom: 42 }),
      });
    });
    try {
      const targets = scanVisibleGuideTargets(box);
      const byKey = new Map(targets.map(t => [t.key, t]));
      for (const k of ['f.bank', 'f.swift', 'f.acct', 'f.tax', 'f.sens']) {
        expect(byKey.get(k)?.currentValue).toBeUndefined();
      }
      expect(byKey.get('f.normal')?.currentValue).toBe('Nordic Buyer');
    } finally {
      box.remove();
    }
  });

  it('AX1-03 & AX1-04: ProductParts masks priceHistory/sources & locks writes; BomPage & FinancePayables mask cost/tax without permissions', async () => {
    const state = baseState();
    state.market.suppliers.push({ id: 'sup-1', code: 'S-1', name: 'Mill A', type: 'fabric', status: 'active' } as any);
    const product: any = {
      id: 'prod-1',
      sku: 'FAB-01',
      name: 'Cotton Twill',
      category: 'fabric',
      unit: '米',
      currency: 'CNY',
      status: 'active',
      createdAt: '2026-10-01T00:00:00Z',
      sources: [{ supplierId: 'sup-1', price: '42.50', currency: 'CNY', moq: '300', leadDays: 15 }],
      priceHistory: [{ at: '2026-10-02T00:00:00Z', supplierId: 'sup-1', from: '40.00', to: '42.50' }],
    };
    state.platform.boms.push({
      id: 'bom-1',
      code: 'BOM-001',
      description: 'Test Jacket BOM',
      currency: 'CNY',
      state: 'Draft',
      lines: [{ description: 'Shell Fabric', quantity: 2, unit: '米', wastagePercent: 3, unitCost: 88.88 }],
      labor: 33.33,
      overhead: 11.11,
      total: 227.53,
      createdAt: '2026-10-05T00:00:00Z',
    } as any);
    state.payables.bills.push({
      id: 'bill-1',
      code: 'AP-AX1',
      supplierId: 'sup-1',
      supplier: 'Mill A',
      invoiceNo: 'INV-AX1',
      invoiceDate: '2026-10-05',
      currency: 'CNY',
      amount: 1130,
      taxAmount: 130,
      taxRate: '13%',
      due: '2026-11-05',
      dueBasis: 'TT',
      state: 'open',
      terms: [],
      lines: [{ purchaseId: 'po-1', purchaseCode: 'PO-1', kind: 'material', amount: 1130 }],
      fileIds: [],
      registeredAt: '2026-10-05T00:00:00Z',
      registeredBy: 'Fin',
    } as any);
    mocks.state = state;
    // Strip cost/supplier/tax_base permissions while keeping view/write basics
    mocks.perms = new Set(['products:read', 'products:write', 'bom:read', 'invoices:read']);
    mocks.pendingCreate = { kind: 'create', requestId: 'pc-1' };

    await act(async () => {
      root.render(
        <MistRoot>
          <ToastProvider>
            <Nav.Provider value={{ route: { view: 'products', id: 'prod-1' }, go: vi.fn() } as any}>
              <ProductProfile product={product} />
            </Nav.Provider>
          </ToastProvider>
        </MistRoot>,
      );
    });
    expect(host.textContent).not.toContain('42.50');
    expect(host.textContent).not.toContain('40.00');
    expect(host.textContent).toContain('已隐藏');
    const editButtons = Array.from(host.querySelectorAll<HTMLButtonElement>('button')).filter(b => ['编辑', '添加', '移除'].includes(b.textContent?.trim() || ''));
    expect(editButtons.length).toBeGreaterThan(0);
    expect(editButtons.every(b => b.disabled)).toBe(true);

    // BomPage cost masking + CSV export
    mocks.pendingCreate = null;
    await act(async () => {
      root.render(
        <MistRoot>
          <ToastProvider>
            <Nav.Provider value={{ route: { view: 'bom', section: 'reference' }, go: vi.fn() } as any}>
              <BomPage />
            </Nav.Provider>
          </ToastProvider>
        </MistRoot>,
      );
    });
    expect(host.textContent).not.toContain('227.53');
    expect(host.textContent).toContain('已隐藏');

    // FinancePayables tax masking + CSV export
    await act(async () => {
      root.render(
        <MistRoot>
          <ToastProvider>
            <Nav.Provider value={{ route: { view: 'payment-vouchers', id: 'bill-1', section: 'payables' }, go: vi.fn() } as any}>
              <FinancePayables />
            </Nav.Provider>
          </ToastProvider>
        </MistRoot>,
      );
    });
    expect(host.textContent).toContain('已隐藏');
    expect(host.textContent).not.toContain('130.00 CNY · 13%');
    const capturedExports: GeneratedExportRequest[] = [];
    const capturedBlobs: Blob[] = [];
    const origCreateObjectUrl = URL.createObjectURL;
    const origRevokeObjectUrl = URL.revokeObjectURL;
    URL.createObjectURL = vi.fn((blob: Blob | MediaSource) => {
      if (blob instanceof Blob) capturedBlobs.push(blob);
      return 'blob:ax1-csv';
    });
    URL.revokeObjectURL = vi.fn();
    const onExport = (e: Event) => {
      e.preventDefault();
      capturedExports.push((e as CustomEvent<GeneratedExportRequest>).detail);
    };
    document.addEventListener(GENERATED_EXPORT_EVENT, onExport);
    try {
      const exportBtn = host.querySelector<HTMLButtonElement>('.mist-payables-export');
      expect(exportBtn).toBeTruthy();
      await act(async () => { fireEvent.click(exportBtn!); });
      expect(capturedExports).toHaveLength(1);
      await capturedExports[0].run();
      expect(capturedBlobs).toHaveLength(1);
      const csvText = await capturedBlobs[0].text();
      expect(csvText).toContain('已隐藏');
      expect(csvText).not.toContain(',130,');
    } finally {
      document.removeEventListener(GENERATED_EXPORT_EVENT, onExport);
      URL.createObjectURL = origCreateObjectUrl;
      URL.revokeObjectURL = origRevokeObjectUrl;
    }
  });

  it('AX1-05 & AX1-06: build-single.mjs uses callback replacer + execFileSync; check-production-assets.mjs rejects invalid ASSET_TIMEOUT_MS and checks unequal sizes', () => {
    const buildSingleSrc = fs.readFileSync(path.resolve('dev-ui-preview/mist-atelier/app/build-single.mjs'), 'utf8');
    expect(buildSingleSrc).toContain('execFileSync');
    expect(buildSingleSrc).toContain("replace('</body>', () =>");
    expect(buildSingleSrc).toContain('/<\\/script/gi');
    expect(buildSingleSrc).toContain('/<\\/style/gi');

    const checkAssetsSrc = fs.readFileSync(path.resolve('scripts/check-production-assets.mjs'), 'utf8');
    expect(checkAssetsSrc).toContain('if (!remote.equals(local))');
    expect(checkAssetsSrc).not.toContain('if (remote.length === local.length && !remote.equals(local))');

    expect(() =>
      execFileSync(process.execPath, ['scripts/check-production-assets.mjs'], {
        env: { ...process.env, ASSET_TIMEOUT_MS: 'not-a-number' },
        stdio: 'pipe',
      }),
    ).toThrow();
  });

  it('AX1-07: PackingRangeDialog honors disabled prop and blocks onApply', async () => {
    const onApply = vi.fn();
    await act(async () => {
      root.render(
        <MistRoot>
          <PackingRangeDialog
            disabled
            fabric={false}
            sources={[{ value: '0', label: 'Line 1', lineId: 'ol-1', plannedQuantity: 100 }]}
            lots={[]}
            unit={() => '件'}
            onClose={() => {}}
            onApply={onApply}
          />
        </MistRoot>,
      );
    });
    const submitBtn = Array.from(document.querySelectorAll<HTMLButtonElement>('button')).find(b => b.textContent?.includes('生成装箱行'))!;
    expect(submitBtn.disabled).toBe(true);
    await act(async () => { fireEvent.click(submitBtn); });
    expect(onApply).not.toHaveBeenCalled();
  });

  it('AX1-08: PlatformVoicePanel remove sends saved baseline instead of NaN/unsaved draft', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({ configured: true, enabled: true, hasKey: true, voice: 'zh_female_1', speed: 10, loudness: 5, revision: 3 }),
      })
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({ configured: false, enabled: false, hasKey: false, voice: 'zh_female_1', speed: 10, loudness: 5, revision: 4 }),
      });
    vi.stubGlobal('fetch', fetchMock);

    await act(async () => {
      root.render(
        <MistRoot>
          <ToastProvider>
            <PlatformVoicePanel sessionKey="sess-voice" />
          </ToastProvider>
        </MistRoot>,
      );
    });
    await act(async () => { await Promise.resolve(); await Promise.resolve(); });

    const speedInput = host.querySelector<HTMLInputElement>('input[aria-label="语速"]')!;
    const voiceInput = host.querySelector<HTMLInputElement>('input[aria-label="音色 ID"]')!;
    await act(async () => {
      fireEvent.change(speedInput, { target: { value: '' } });
      fireEvent.change(voiceInput, { target: { value: 'invalid voice id!!!' } });
    });

    const openRemove = Array.from(host.querySelectorAll<HTMLButtonElement>('button')).find(b => b.textContent === '移除连接')!;
    await act(async () => { fireEvent.click(openRemove); });
    const confirmRemove = Array.from(document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')).find(b => b.textContent === '移除')!;
    await act(async () => { fireEvent.click(confirmRemove); });
    await act(async () => { await Promise.resolve(); });

    expect(fetchMock).toHaveBeenCalledTimes(2);
    const putBody = JSON.parse(fetchMock.mock.calls[1][1].body);
    expect(putBody).toEqual({
      revision: 3,
      enabled: false,
      voice: 'zh_female_1',
      speed: 10,
      loudness: 5,
      clearKey: true,
    });
  });

  it('AX1-10: PlatformSettingsPage surfaces post-create staff refresh failure and PlatformAiProviders blocks step switch in-flight', async () => {
    mocks.settings.mockResolvedValue({ defaults: { plan: 'Pro', seatLimit: 20 } });
    mocks.staff
      .mockResolvedValueOnce({ staff: [] })
      .mockRejectedValueOnce(new Error('刷新人员列表失败'));
    mocks.createStaff.mockResolvedValueOnce({
      staff: { id: 'st-2', email: 'staff2@example.com' },
      invitation: { status: 'sent', message: '已发送邀请' },
    });

    await act(async () => {
      root.render(
        <MistRoot>
          <ToastProvider>
            <Nav.Provider value={{ route: { view: 'platform-settings' }, go: vi.fn() } as any}>
              <PlatformSettingsPage />
            </Nav.Provider>
          </ToastProvider>
        </MistRoot>,
      );
    });
    await act(async () => { await Promise.resolve(); });

    const staffStep = Array.from(host.querySelectorAll<HTMLButtonElement>('button')).find(b => b.textContent?.includes('平台人员'))!;
    await act(async () => { fireEvent.click(staffStep); });
    await act(async () => { await Promise.resolve(); });

    const addBtn = Array.from(host.querySelectorAll<HTMLButtonElement>('button')).find(b => b.textContent?.includes('新增平台人员'))!;
    await act(async () => { fireEvent.click(addBtn); });

    const nameInput = document.querySelector<HTMLInputElement>('input[aria-label="平台人员姓名"]')!;
    const emailInput = document.querySelector<HTMLInputElement>('input[aria-label="平台人员邮箱"]')!;
    await act(async () => {
      fireEvent.change(nameInput, { target: { value: 'New Staff' } });
      fireEvent.change(emailInput, { target: { value: 'staff2@example.com' } });
    });
    const submitBtn = Array.from(document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')).find(b => b.textContent === '创建平台账号')!;
    await act(async () => { fireEvent.click(submitBtn); });
    await act(async () => { await Promise.resolve(); await Promise.resolve(); });

    expect(host.textContent).toContain('刷新人员列表失败');

    // PlatformAiProviders registers active in-flight page navigation guard while saving
    let resolveSave!: (value: any) => void;
    const fetchMock = vi.fn((url: string, init?: RequestInit) => {
      if (url.endsWith('/providers') && init?.method === 'POST') {
        return new Promise(res => { resolveSave = res; });
      }
      if (url.endsWith('/voice')) {
        return Promise.resolve({
          ok: true,
          status: 200,
          json: async () => ({ configured: false, enabled: false, hasKey: false, voice: 'zh_female_1', speed: 0, loudness: 0, revision: 1 }),
        });
      }
      return Promise.resolve({
        ok: true,
        status: 200,
        json: async () => ({ chatgpt: null, api: { providers: [], order: ['chatgpt-subscription'] }, env: [] }),
      });
    });
    vi.stubGlobal('fetch', fetchMock);

    const registeredGuards: PageNavigationGuard[] = [];
    await act(async () => {
      root.render(
        <MistRoot>
          <ToastProvider>
            <PageNavigationGuardContext.Provider value={g => { registeredGuards.push(g); return () => { const i = registeredGuards.indexOf(g); if (i >= 0) registeredGuards.splice(i, 1); }; }}>
              <PlatformAiProvidersPanel sessionKey="sess-ai" />
            </PageNavigationGuardContext.Provider>
          </ToastProvider>
        </MistRoot>,
      );
    });
    await act(async () => { await Promise.resolve(); await Promise.resolve(); });

    const addApiBtn = Array.from(host.querySelectorAll<HTMLButtonElement>('button')).find(b => b.textContent?.includes('添加 API 服务'))!;
    await act(async () => { fireEvent.click(addApiBtn); });
    const providerName = document.querySelector<HTMLInputElement>('input[aria-label="名称"]')!;
    const providerUrl = document.querySelector<HTMLInputElement>('input[aria-label="接口地址"]')!;
    const providerModel = document.querySelector<HTMLInputElement>('input[aria-label="模型标识"]')!;
    const providerKey = document.querySelector<HTMLInputElement>('input[aria-label="API Key"]')!;
    await act(async () => {
      fireEvent.change(providerName, { target: { value: 'MyAPI' } });
      fireEvent.change(providerUrl, { target: { value: 'https://api.example.com/v1' } });
      fireEvent.change(providerModel, { target: { value: 'gpt-x' } });
      fireEvent.change(providerKey, { target: { value: 'sk-test-123' } });
    });
    const saveBtn = Array.from(document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')).find(b => b.textContent === '保存')!;
    await act(async () => { fireEvent.click(saveBtn); });

    // LIFO guard chain must cancel immediately via inFlightGuard without calling proceed while POST is in-flight
    let proceeded = false;
    let cancelled = false;
    runPageNavigationGuards(registeredGuards, () => { proceeded = true; }, () => { cancelled = true; });
    expect(proceeded).toBe(false);
    expect(cancelled).toBe(true);

    await act(async () => {
      resolveSave({
        ok: true,
        status: 200,
        json: async () => ({ chatgpt: null, api: { providers: [], order: ['chatgpt-subscription'] }, env: [] }),
      });
      await Promise.resolve();
      await Promise.resolve();
    });
  });

  it('AX1-11, AX1-12 & AX1-13: AiGuideOverlay/DateInput respect fieldset[disabled]; Select ignores IME; mobile sidebar exempts agent bar & toast', async () => {
    const onStepChange = vi.fn();
    await act(async () => {
      root.render(
        <MistRoot>
          <fieldset disabled>
            <button type="button" data-ai-guide="locked.btn">Locked</button>
            <DateInput aria-label="锁日期" value="2026-10-15" onChange={() => {}} />
          </fieldset>
          <Select aria-label="状态选" value="a" onChange={() => {}} options={[{ value: 'a', label: 'A' }, { value: 'b', label: 'B' }]} />
          <AiGuideOverlay
            steps={[
              { target: 'locked.btn', title: 'Click', body: 'Do it' },
              { target: 'next.btn', title: 'Next', body: 'Step 2' },
            ]}
            activeIndex={0}
            onStepChange={onStepChange}
            onClose={() => {}}
          />
        </MistRoot>,
      );
    });

    // AX1-11: clicking button inside <fieldset disabled> must not advance AiGuideOverlay
    const lockedBtn = host.querySelector<HTMLButtonElement>('[data-ai-guide="locked.btn"]')!;
    await act(async () => { fireEvent.click(lockedBtn); });
    expect(onStepChange).not.toHaveBeenCalled();

    // AX1-12a: DateInput inside <fieldset disabled> ignores pointerDown (does not focus or preventDefault)
    const dateInput = host.querySelector<HTMLInputElement>('input[aria-label="锁日期"]')!;
    const ptrEvent = new MouseEvent('pointerdown', { bubbles: true, cancelable: true, button: 0 });
    dateInput.dispatchEvent(ptrEvent);
    expect(ptrEvent.defaultPrevented).toBe(false);

    // AX1-12b: Select trigger ignores IME composing Enter (keyCode 229)
    const selectEl = host.querySelector<HTMLSelectElement>('select[aria-label="状态选"]')!;
    await act(async () => {
      fireEvent.keyDown(selectEl, { key: 'Enter', keyCode: 229 });
    });
    expect(document.querySelector('[role="listbox"]')).toBeNull();

    // AX1-13: Mobile sidebar focus trap exempts .mist-ui-agent-bar
    const stopBtn = document.createElement('button');
    stopBtn.textContent = '停止接管';
    const agentBar = document.createElement('div');
    agentBar.className = 'mist-ui-agent-bar';
    agentBar.appendChild(stopBtn);
    document.body.appendChild(agentBar);
    try {
      await act(async () => {
        root.render(
          <MistRoot>
            <MistSidebarPresentation
              sections={[{ id: 's1', items: [{ id: 'home', label: '工作台', icon: Home }] }]}
              activeId="home"
              onNavigate={() => {}}
              mobileOpen
              account={{ name: 'Tester', caption: 'Admin', onClick: () => {} }}
            />
          </MistRoot>,
        );
      });
      await act(async () => {
        stopBtn.focus();
        stopBtn.dispatchEvent(new FocusEvent('focusin', { bubbles: true }));
      });
      expect(document.activeElement).toBe(stopBtn);
    } finally {
      agentBar.remove();
    }
  });

  it('AX1-14 & AX1-15: bankMoney/fxUnallocatedMinor handle NaN safely & OrderActualCostPanel locks modals under wsPending', async () => {
    expect(bankMoney(Number.NaN, 'USD')).toBe('—');
    expect(bankMoney(Number.POSITIVE_INFINITY, 'USD')).toBe('—');
    expect(fxUnallocatedMinor({ amount: Number.NaN, receipts: [{ amount: 10 }] } as any)).toBe(-1000);
    expect(fxUnallocatedMinor({ amount: 100, receipts: [{ amount: Number.NaN }] } as any)).toBe(10000);

    const state = baseState();
    state.orders.push({ id: 'o1', code: 'SO-1', customer: 'Buyer', customerId: 'c1', type: 'fabric', currency: 'USD', amount: 1000, createdAt: '2026-10-01T00:00:00Z', due: '2026-11-01', progress: 50, state: '执行中', tone: 'accent', owner: 'Tester', ownerId: 'u-ax1' } as any);
    (state as any).orderCosts = {
      expenses: [{
        id: 'exp-1', code: 'EXP-1', date: '2026-10-05', category: 'freight', vendor: 'Fwd', ref: 'REF-1',
        amount: 500, currency: 'CNY', scope: 'orders', basis: 'amount',
        shares: [{ orderId: 'o1', orderCode: 'SO-1', amount: 500 }],
        createdAt: '2026-10-05T00:00:00Z', actor: 'Tester',
      }],
    };
    mocks.state = state;
    mocks.pending = null;

    await act(async () => {
      root.render(
        <MistRoot>
          <ToastProvider>
            <Nav.Provider value={{ route: { view: 'bom' }, go: vi.fn() } as any}>
              <OrderActualCostPanel state={state} asOf="2026-10-15" canWrite busy={false} run={mocks.run} />
            </Nav.Provider>
          </ToastProvider>
        </MistRoot>,
      );
    });

    // Open "作废此条" dialog while idle, then flip wsPending -> true and re-render
    const voidBtn = host.querySelector<HTMLButtonElement>('button[aria-label="作废此条 EXP-1"]')!;
    await act(async () => { fireEvent.click(voidBtn); });
    const reasonInput = document.querySelector<HTMLInputElement>('input[aria-label="作废原因"]')!;
    await act(async () => { fireEvent.change(reasonInput, { target: { value: '录错' } }); });

    mocks.pending = { kind: 'command', requestId: 'p-lock' };
    await act(async () => {
      root.render(
        <MistRoot>
          <ToastProvider>
            <Nav.Provider value={{ route: { view: 'bom' }, go: vi.fn() } as any}>
              <OrderActualCostPanel state={state} asOf="2026-10-15" canWrite busy={false} run={mocks.run} />
            </Nav.Provider>
          </ToastProvider>
        </MistRoot>,
      );
    });
    const confirmVoid = Array.from(document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')).find(b => b.textContent === '作废此条')!;
    expect(confirmVoid.disabled).toBe(true);
    expect(document.querySelector<HTMLInputElement>('input[aria-label="作废原因"]')!.disabled).toBe(true);
  });
});
