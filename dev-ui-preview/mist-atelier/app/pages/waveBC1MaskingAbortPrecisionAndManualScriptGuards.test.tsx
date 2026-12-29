// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { MistRoot, ToastProvider } from '../../../../components/mist';
import { createMistState, type MistContext, type MistState } from '../../../../server/src/shared/mistWorkspace';
import { Nav } from '../nav';
import { GENERATED_EXPORT_EVENT, type GeneratedExportRequest } from '../runtime/exportRequests';
import { resetMistAuthRecheckCooldownForTest } from '../runtime/authRecheck';
import { organizationApi } from '../runtime/organization';
import { reviewSignatureImage, type MistReview } from '../runtime/reviews';
import { computeCartonEnd } from './modules/PackingRangeDialog';
import { buildCoverage } from '../../../../scripts/manual-coverage.mjs';
import { publicManualCatalog } from '../../../../scripts/manual-catalog.mjs';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

const mocks = vi.hoisted(() => ({
  state: null as MistState | null,
  workspace: {
    id: 'ws-bc1',
    name: 'Test Workspace',
    ownerId: 'u-owner',
    revision: 8,
    access: { role: 'member', canManageMembers: false, hidden: [] },
  } as any,
  loading: false,
  saving: false,
  error: '',
  pending: null as any,
  pendingCreate: null as any,
  run: vi.fn(async () => ({ revision: 9, result: { id: 'res-1' } })),
  refresh: vi.fn(async () => {}),
  platformAdminApi: {
    settings: vi.fn(),
    saveSettings: vi.fn(),
    staff: vi.fn(),
    createStaff: vi.fn(),
    updateStaff: vi.fn(),
    resendStaff: vi.fn(),
    audit: vi.fn(),
    list: vi.fn(),
    members: vi.fn(),
    companySettings: vi.fn(async () => ({ snapshot: { settings: {} } })),
    create: vi.fn(),
    update: vi.fn(),
    addMember: vi.fn(),
    resendMember: vi.fn(),
  },
  perms: new Set<string>([
    'inventory:read',
    'inventory:write',
    'orders:read',
    'orders:write',
    'quotations:read',
    'quotations:write',
    'pricing:read',
    'sensitive:cost',
    'sensitive:profit',
    'users:admin',
  ]),
  roles: new Set<string>(['member']),
  session: {
    sessionKey: 'sess-bc1-a',
    localMode: false,
    status: 'authenticated',
    user: { id: 'u-1', displayName: 'Test User', platformRole: 'platform_admin' as string | undefined } as any,
    hasPermission: (p: string) => mocks.perms.has(p),
    canAccessView: () => true,
    hasRole: (...rs: string[]) => rs.some(r => mocks.roles.has(r)),
  } as any,
  route: { view: 'inventory', id: undefined, section: undefined, detail: undefined } as any,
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
      readFile: vi.fn(),
      fileUrl: () => '',
    }),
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

vi.mock('../runtime/platformAdmin', async () => {
  const actual = await vi.importActual<typeof import('../runtime/platformAdmin')>('../runtime/platformAdmin');
  return {
    ...actual,
    platformAdminApi: mocks.platformAdminApi,
  };
});

import { InventoryPage } from './modules/InventoryPage';
import { QuotationCostingPage } from './modules/QuotationCostingPage';
import { PlatformAiProvidersPanel } from './modules/PlatformAiProviders';
import { PlatformVoicePanel } from './modules/PlatformVoicePanel';
import { AiSubscriptionPanel } from './modules/AiSubscriptionPanel';
import { AdminApprovalAuthorities } from './modules/AdminApprovalAuthorities';
import { PlatformSettingsPage } from './PlatformSettingsPage';

function makeCtx(): MistContext {
  let seq = 0;
  return {
    id: () => `bc1-${++seq}`,
    consumeBusinessNumber: (prefix: string) => `${prefix}-2026-${String(++seq).padStart(4, '0')}`,
    now: '2026-10-25T08:00:00Z',
    actorId: 'u-1',
    actorName: 'Test User',
    members: [{ id: 'u-1', name: 'Test User', active: true, groups: ['fabric', 'garment'] }],
  };
}

let container: HTMLDivElement | null = null;
let root: Root | null = null;
const originalFetch = globalThis.fetch;

function mount(node: React.ReactElement) {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  act(() => {
    root!.render(
      <MistRoot>
        <ToastProvider>
          <Nav.Provider value={{ route: mocks.route, go: mocks.go } as any}>{node}</Nav.Provider>
        </ToastProvider>
      </MistRoot>,
    );
  });
  return container;
}

function rerender(node: React.ReactElement) {
  act(() => {
    root!.render(
      <MistRoot>
        <ToastProvider>
          <Nav.Provider value={{ route: mocks.route, go: mocks.go } as any}>{node}</Nav.Provider>
        </ToastProvider>
      </MistRoot>,
    );
  });
}

async function flushMicrotasks(rounds = 6) {
  for (let i = 0; i < rounds; i++) {
    await act(async () => {
      await Promise.resolve();
    });
  }
}

beforeEach(() => {
  mocks.state = createMistState(makeCtx(), 'empty');
  mocks.loading = false;
  mocks.saving = false;
  mocks.error = '';
  mocks.pending = null;
  mocks.pendingCreate = null;
  mocks.run.mockClear();
  mocks.refresh.mockClear();
  mocks.go.mockClear();
  mocks.session.sessionKey = 'sess-bc1-a';
  mocks.session.user = { id: 'u-1', displayName: 'Test User', platformRole: 'platform_admin' };
  mocks.perms = new Set([
    'inventory:read',
    'inventory:write',
    'orders:read',
    'orders:write',
    'quotations:read',
    'quotations:write',
    'pricing:read',
    'sensitive:cost',
    'sensitive:profit',
    'users:admin',
  ]);
  mocks.roles = new Set(['member']);
  mocks.route = { view: 'inventory', id: undefined, section: undefined, detail: undefined };
  Object.values(mocks.platformAdminApi).forEach(fn => fn.mockReset());
  mocks.platformAdminApi.companySettings.mockResolvedValue({ snapshot: { settings: {} } });
  resetMistAuthRecheckCooldownForTest();
});

afterEach(() => {
  if (root) {
    act(() => {
      root!.unmount();
    });
    root = null;
  }
  if (container) {
    container.remove();
    container = null;
  }
  globalThis.fetch = originalFetch;
  vi.restoreAllMocks();
});

describe('Wave BC1 regressions: masking, AbortSignal lifecycle, BigInt carton math & manual scripts', () => {
  it('BC1-01: InventoryPage renders scopeMasked reservations as muted "其他团队预留" without release button, while visible own reservations keep release action', () => {
    const state = mocks.state!;
    state.orders.push({
      id: 'ord-own',
      code: 'SO-2026-0001',
      customerId: 'cust-1',
      customer: 'Demo Buyer',
      type: 'fabric',
      currency: 'USD',
      amount: 1000,
      state: '生产中',
      delivery: '2026-12-01',
      owner: 'Test User',
      ownerId: 'u-1',
      lines: [{ id: 'line-own', name: 'Poplin 40s', style: 'POP-40', qty: '100', unit: 'm', price: '10.00', amount: '1000.00' }],
    } as any);
    state.fulfillment.warehouses.push({
      id: 'wh-1',
      code: 'WH-01',
      name: 'Main Warehouse',
      address: 'No. 1 Textile Rd',
      custodian: 'company',
      active: true,
    } as any);
    state.fulfillment.stock.push({
      id: 'stk-bc1',
      name: 'Poplin 40s',
      orderId: 'ord-own',
      lineId: 'line-own',
      warehouseId: 'wh-1',
      location: 'A-01',
      owner: 'Company',
      unit: 'm',
      quantity: 100,
      available: 100,
      onHand: 100,
      locked: 0,
      createdAt: '2026-10-20T08:00:00Z',
      sourceKind: 'other',
      otherReceipt: { reason: 'opening', source: 'Opening Balance', evidence: 'INIT-1' },
      reservations: [
        {
          id: 'res-masked',
          orderId: '',
          lineId: '',
          quantity: 30,
          released: 0,
          consumed: 0,
          purpose: '其他团队预留',
          at: '2026-10-21T08:00:00Z',
          actor: 'Other Team',
          scopeMasked: true,
        } as any,
        {
          id: 'res-own',
          orderId: 'ord-own',
          lineId: 'line-own',
          quantity: 20,
          released: 0,
          consumed: 0,
          purpose: '大货备料',
          at: '2026-10-22T08:00:00Z',
          actor: 'Test User',
        },
      ],
    } as any);

    mocks.route = { view: 'inventory', id: 'stk-bc1' };
    const host = mount(<InventoryPage />);
    expect(host.textContent).toContain('其他团队预留');

    const rows = Array.from(host.querySelectorAll('[role="row"]')).filter(r =>
      r.textContent?.includes('30') || r.textContent?.includes('大货备料'),
    );
    const maskedRow = rows.find(r => r.textContent?.includes('30'));
    const ownRow = rows.find(r => r.textContent?.includes('大货备料'));
    expect(maskedRow).toBeTruthy();
    expect(ownRow).toBeTruthy();
    expect(maskedRow!.textContent).toContain('其他团队预留');
    expect(maskedRow!.querySelectorAll('button').length).toBe(0);
    const releaseBtn = Array.from(ownRow!.querySelectorAll('button')).find(b => b.textContent?.trim() === '释放');
    expect(releaseBtn).toBeTruthy();
  });

  it('BC1-02: QuotationCostingPage renders historyEvidenceMasked as "已隐藏" in detail view and CSV export', async () => {
    const state = mocks.state!;
    state.market.quotations.push({
      id: 'qt-bc1',
      code: 'QT-2026-0001',
      customerId: 'cust-1',
      customer: 'Demo Buyer',
      currency: 'USD',
      status: 'Draft',
      total: '1200.00',
      createdAt: '2026-10-20T08:00:00Z',
      updatedAt: '2026-10-20T08:00:00Z',
      lines: [
        {
          id: 'ql-1',
          family: 'fabric',
          name: 'Cotton Twill',
          style: 'CT-20',
          qty: '100',
          unit: 'm',
          price: '12.00',
          amount: '1200.00',
        },
      ],
      costingSnapshots: [
        {
          id: 'snap-masked-1',
          lineId: 'ql-1',
          modelVersion: 'v2',
          createdAt: '2026-10-21T08:00:00Z',
          actor: 'Test User',
          appliedPrice: true,
          historyEvidenceMasked: true,
          files: [],
          target: {
            quotationCode: 'QT-2026-0001',
            customer: 'Demo Buyer',
            currency: 'USD',
            line: { id: 'ql-1', style: 'CT-20', name: 'Cotton Twill', qty: '100', unit: 'm', price: '12.00', amount: '1200.00' },
          },
          input: {
            mode: 'supplier',
            allocationQuantity: '100',
            currency: 'USD',
            unit: 'm',
            sourceSpecification: '',
            supplierId: '',
            supplierPrice: '8.00',
            sourceDate: '2026-10-20',
            sourceValidUntil: '2026-11-20',
            sourceTerms: 'FOB',
            basis: 'Factory quote',
            fileIds: [],
            components: [],
            method: 'markup',
            targetPercent: '50',
            strategyBasis: 'Standard margin',
            proposedPrice: '12.00',
          },
          result: {
            cost: '8.00',
            suggestedQuotePrice: '12.00',
            components: [],
          },
        } as any,
      ],
    } as any);

    const capturedBlobs: Blob[] = [];
    const origCreate = URL.createObjectURL;
    const origRevoke = URL.revokeObjectURL;
    const onExport = (ev: Event) => {
      ev.preventDefault();
      const detail = (ev as CustomEvent<GeneratedExportRequest>).detail;
      void detail.run();
    };
    document.addEventListener(GENERATED_EXPORT_EVENT, onExport);
    URL.createObjectURL = vi.fn((blob: Blob) => {
      capturedBlobs.push(blob);
      return 'blob:bc1-csv';
    }) as any;
    URL.revokeObjectURL = vi.fn() as any;

    try {
      mocks.route = { view: 'quotations', id: 'qt-bc1', section: 'costing:ql-1' };
      const host = mount(<QuotationCostingPage />);
      expect(host.textContent).toContain('历史依据');
      expect(host.textContent).toContain('已隐藏');

      const exportBtn = Array.from(host.querySelectorAll('button')).find(b => b.textContent?.includes('导出本条目核算'));
      expect(exportBtn).toBeTruthy();
      const clickSpy = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
      act(() => {
        exportBtn!.click();
      });
      clickSpy.mockRestore();
      expect(capturedBlobs.length).toBe(1);
      const csvText = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result ?? ''));
        reader.onerror = () => reject(reader.error);
        reader.readAsText(capturedBlobs[0]);
      });
      expect(csvText).toContain('已隐藏');
      expect(csvText).not.toContain('未选历史依据');
    } finally {
      document.removeEventListener(GENERATED_EXPORT_EVENT, onExport);
      URL.createObjectURL = origCreate;
      URL.revokeObjectURL = origRevoke;
    }
  });

  it('BC1-03: PlatformAiProvidersPanel, PlatformVoicePanel & AiSubscriptionPanel abort in-flight fetches on unmount/session switch and suppress 401 recheck when aborted', async () => {
    const capturedSignals: AbortSignal[] = [];
    const pendingResolvers: Array<(res: Response) => void> = [];
    let recheckCount = 0;
    const onRecheck = () => { recheckCount += 1; };
    window.addEventListener('bambook:mist:auth-recheck', onRecheck);

    globalThis.fetch = vi.fn((_input: RequestInfo | URL, init?: RequestInit) => {
      if (init?.signal) capturedSignals.push(init.signal);
      return new Promise<Response>(resolve => {
        pendingResolvers.push(resolve);
      });
    }) as any;

    try {
      mount(
        <>
          <PlatformAiProvidersPanel sessionKey="sess-1" />
          <PlatformVoicePanel sessionKey="sess-1" />
          <AiSubscriptionPanel sessionKey="sess-1" mode="platform" />
        </>,
      );
      await flushMicrotasks();
      expect(capturedSignals.length).toBeGreaterThanOrEqual(3);
      expect(capturedSignals.every(s => !s.aborted)).toBe(true);

      // Unmount must abort all active requests
      act(() => {
        root!.unmount();
      });
      root = null;
      expect(capturedSignals.every(s => s.aborted)).toBe(true);

      // Even if a late 401 response resolves after caller abort, auth recheck must stay silent
      for (const resolve of pendingResolvers) {
        resolve(new Response(JSON.stringify({ error: { message: 'Unauthorized' } }), { status: 401 }));
      }
      await flushMicrotasks();
      expect(recheckCount).toBe(0);
    } finally {
      window.removeEventListener('bambook:mist:auth-recheck', onRecheck);
    }
  });

  it('BC1-04: organizationApi forwards AbortSignal on orderApprovalAuthorities/supplierApprovalAuthority/memberCandidates, suppresses aborted 401 recheck, and AdminApprovalAuthorities aborts on unmount', async () => {
    const signals: AbortSignal[] = [];
    let recheckCount = 0;
    const onRecheck = () => { recheckCount += 1; };
    window.addEventListener('bambook:mist:auth-recheck', onRecheck);

    try {
      // Direct organizationApi aborted-401 suppression check
      const c1 = new AbortController();
      globalThis.fetch = vi.fn((_url: RequestInfo | URL, init?: RequestInit) => {
        if (init?.signal) signals.push(init.signal);
        c1.abort();
        return Promise.resolve(new Response(JSON.stringify({ ok: false, message: 'Unauthorized' }), { status: 401 }));
      }) as any;

      await expect(organizationApi.orderApprovalAuthorities(c1.signal)).rejects.toThrow();
      expect(recheckCount).toBe(0);

      const c2 = new AbortController();
      await expect(organizationApi.supplierApprovalAuthority('purchase', 'fabric', c2.signal)).rejects.toThrow();
      const c3 = new AbortController();
      await expect(organizationApi.memberCandidates('team-1', c3.signal)).rejects.toThrow();
      expect(signals.length).toBe(3);

      // AdminApprovalAuthorities unmount aborts in-flight fetch
      const panelSignals: AbortSignal[] = [];
      globalThis.fetch = vi.fn((_url: RequestInfo | URL, init?: RequestInit) => {
        if (init?.signal) panelSignals.push(init.signal);
        return new Promise<Response>(() => {});
      }) as any;

      mount(<AdminApprovalAuthorities />);
      await flushMicrotasks();
      expect(panelSignals.length).toBe(1);
      expect(panelSignals[0].aborted).toBe(false);
      act(() => {
        root!.unmount();
      });
      root = null;
      expect(panelSignals[0].aborted).toBe(true);
    } finally {
      window.removeEventListener('bambook:mist:auth-recheck', onRecheck);
    }
  });

  it('BC1-05: PlatformSettingsPage aborts manual reload on section switch/unmount and resets page to 1 on session change', async () => {
    const auditSignals: AbortSignal[] = [];
    const auditPages: number[] = [];
    mocks.platformAdminApi.settings.mockResolvedValue({ defaults: { plan: 'standard', seatLimit: 20 } });
    mocks.platformAdminApi.staff.mockResolvedValue({ staff: [] });
    mocks.platformAdminApi.audit.mockImplementation((page: number, signal?: AbortSignal) => {
      auditPages.push(page);
      if (signal) auditSignals.push(signal);
      return Promise.resolve({
        logs: [{ id: `log-${page}`, createdAt: '2026-10-25T08:00:00Z', actor: { displayName: 'Admin' }, action: 'update_settings', targetId: 't-1' }],
        total: 90,
      });
    });

    const host = mount(<PlatformSettingsPage />);
    await flushMicrotasks();

    // Switch to audit tab
    const auditStep = Array.from(host.querySelectorAll('button')).find(b => b.textContent?.includes('操作记录'));
    expect(auditStep).toBeTruthy();
    act(() => {
      auditStep!.click();
    });
    await flushMicrotasks();
    expect(auditPages).toContain(1);

    // Go to page 2
    const nextBtn = Array.from(host.querySelectorAll('button')).find(b => b.textContent?.trim() === '下一页');
    expect(nextBtn).toBeTruthy();
    act(() => {
      nextBtn!.click();
    });
    await flushMicrotasks();
    expect(auditPages).toContain(2);

    // Change sessionKey -> page must reset to 1 and re-fetch page 1 (never stale page 2)
    auditPages.length = 0;
    mocks.session.sessionKey = 'sess-bc1-b';
    rerender(<PlatformSettingsPage />);
    await flushMicrotasks();
    expect(auditPages[0]).toBe(1);
    expect(auditPages).not.toContain(2);

    // Now test manual refresh on staff tab is aborted when switching away
    let staffSignal: AbortSignal | undefined;
    mocks.platformAdminApi.staff.mockImplementationOnce((signal?: AbortSignal) => {
      staffSignal = signal;
      return Promise.resolve({ staff: [] });
    });
    const staffStep = Array.from(host.querySelectorAll('button')).find(b => b.textContent?.includes('平台人员'));
    act(() => {
      staffStep!.click();
    });
    await flushMicrotasks();

    mocks.platformAdminApi.staff.mockImplementationOnce((signal?: AbortSignal) => {
      staffSignal = signal;
      return new Promise(() => {});
    });
    const refreshStaffBtn = Array.from(host.querySelectorAll('button')).find(b => b.textContent?.includes('刷新人员'));
    expect(refreshStaffBtn).toBeTruthy();
    act(() => {
      refreshStaffBtn!.click();
    });
    await flushMicrotasks();
    expect(staffSignal).toBeTruthy();
    expect(staffSignal!.aborted).toBe(false);

    // Switch back to defaults -> manual staff refresh signal must be aborted immediately
    const defaultsStep = Array.from(host.querySelectorAll('button')).find(b => b.textContent?.includes('开户默认设置'));
    act(() => {
      defaultsStep!.click();
    });
    await flushMicrotasks();
    expect(staffSignal!.aborted).toBe(true);
  });

  it('BC1-06: reviewSignatureImage enforces caller abort across hanging response.arrayBuffer() and suppresses 401 recheck when aborted', async () => {
    const row = {
      id: 'rev-1',
      workspaceId: 'ws-bc1',
      signatureFileId: 'sig-file-1',
      local: false,
    } as MistReview;

    let recheckCount = 0;
    const onRecheck = () => { recheckCount += 1; };
    window.addEventListener('bambook:mist:auth-recheck', onRecheck);

    try {
      // 1) Hanging arrayBuffer() settles immediately to null when caller cancels (never hangs)
      const c1 = new AbortController();
      globalThis.fetch = vi.fn(async () => ({
        ok: true,
        status: 200,
        arrayBuffer: () => new Promise<ArrayBuffer>(() => {}),
      })) as any;
      const pending = reviewSignatureImage(row, c1.signal);
      await Promise.resolve();
      c1.abort(new DOMException('Cancelled', 'AbortError'));
      expect(await pending).toBeNull();

      // 2) 401 response after caller abort returns null and must NOT fire requestMistAuthRecheck
      const c2 = new AbortController();
      globalThis.fetch = vi.fn(async () => {
        c2.abort();
        return { ok: false, status: 401, arrayBuffer: async () => new ArrayBuffer(0) };
      }) as any;
      expect(await reviewSignatureImage(row, c2.signal)).toBeNull();
      expect(recheckCount).toBe(0);

      // 3) Hanging arrayBuffer() without caller abort times out cleanly at 30s inside the shared timeout
      vi.useFakeTimers();
      try {
        globalThis.fetch = vi.fn(async () => ({
          ok: true,
          status: 200,
          arrayBuffer: () => new Promise<ArrayBuffer>(() => {}),
        })) as any;
        const slow = reviewSignatureImage(row);
        const settled = slow.then(() => 'ok', (err: any) => err);
        await vi.advanceTimersByTimeAsync(30_050);
        expect(await settled).toMatchObject({ code: 'TIMEOUT' });
      } finally {
        vi.useRealTimers();
      }
    } finally {
      window.removeEventListener('bambook:mist:auth-recheck', onRecheck);
    }
  });

  it('BC1-07: computeCartonEnd eliminates IEEE-754 division drift via 4-decimal BigInt scaling', () => {
    expect(computeCartonEnd('CTN-001', 5.7, 0.3)).toEqual({ to: 'CTN-019', count: 19, remainder: 0 });
    expect(computeCartonEnd('CTN-001', 5.8, 0.3)).toEqual({ to: 'CTN-019', count: 19, remainder: 0.1 });
    expect(computeCartonEnd('C01', 0.6, 0.2)).toEqual({ to: 'C03', count: 3, remainder: 0 });
    expect(computeCartonEnd('C001', 100.0005, 10)).toEqual({ to: 'C010', count: 10, remainder: 0.0005 });
  });

  it('BC1-08: manual-coverage buildCoverage propagates catalog.issues so malformed lessons fail checks', () => {
    const cov = buildCoverage({
      matrix: { modes: { trade: '贸易' }, tasks: [] },
      catalog: {
        lessons: [],
        tracks: [],
        totals: { lessons: 0, steps: 0, images: 0 },
        verification: {},
        issues: [{ lessonId: 'lesson-broken', code: 'MISSING_IMAGE', message: '步骤图片缺失' }],
      },
      commands: new Set(),
      views: new Set(),
    });
    expect(cov.issues).toEqual([
      { id: 'lesson-broken', message: '[MISSING_IMAGE] 步骤图片缺失' },
    ]);
  });

  it('BC1-09: wiki-check passes full ISO-8601 generatedAtIso to publicManualCatalog so teaching.build.generatedAt is non-null', () => {
    const src = fs.readFileSync(path.resolve(process.cwd(), 'scripts/wiki-check.mjs'), 'utf8');
    expect(src).toContain('const generatedAtIso = new Date().toISOString();');
    expect(src).toContain('publicManualCatalog(courses, { commit: head, productVersion: version, generatedAt: generatedAtIso })');

    const iso = '2026-10-25T08:00:00.000Z';
    const pub = publicManualCatalog(
      { lessons: [], tracks: [], totals: { lessons: 0, steps: 0, images: 0 }, verification: {}, issues: [] },
      { generatedAt: iso, mainCommit: 'abc1234', productVersion: '0.8.0' },
    );
    expect(pub.build.generatedAt).toBe(iso);
  });
});
