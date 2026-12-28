// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MistRoot, ToastProvider } from '../../../../components/mist';
import { PageNavigationGuardContext, usePageNavigationController } from '../../../../components/mist/pageNavigation';
import { setInterfaceLanguage } from '../../../../services/interfaceLanguage';
import { createMistState, type MistContext, type MistState } from '../../../../server/src/shared/mistWorkspace';
import { View } from '../../../../types';
import { Nav, type Route } from '../nav';

const env = vi.hoisted(() => ({
  state: null as MistState | null,
  workspace: {
    id: 'ws-al1',
    name: 'AL1 Demo Co',
    revision: 1,
    ownerId: 'user-al1',
    access: { companyLibrary: true, hidden: [] },
    members: [{ id: 'user-al1', name: 'AL1 Tester', active: true }],
  } as any,
  loading: false,
  saving: false,
  pending: null as any,
  pendingCreate: null as any,
  error: '',
  dailyBrief: null as any,
  agentTaskNotices: null as any,
  commandRecovery: null as any,
  run: vi.fn(),
  refresh: vi.fn(),
  recover: vi.fn(),
  dismissError: vi.fn(),
  uploadFile: vi.fn(),
  downloadFile: vi.fn(),
  readFile: vi.fn(),
  fileUrl: vi.fn(() => ''),
  user: { id: 'user-al1', displayName: 'AL1 Tester', companyId: 'co-al1' },
  sessionKey: 'al1-session',
  localMode: false,
  platformOperator: false,
  permissions: new Set<string>(),
  roles: new Set<string>(),
  deniedViews: new Set<View>(),
  csvCalls: [] as Array<{ filename: string; headers: string[]; rows: unknown[][] }>,
  apiCalls: [] as Array<{ path: string; init?: RequestInit }>,
}));

vi.mock('../runtime/workspace', () => ({
  useMistWorkspace: () => env,
  useOptionalMistWorkspace: () => env,
  mistApiRequest: vi.fn(async (path: string, init?: RequestInit) => {
    env.apiCalls.push({ path, init });
    if (path.endsWith('/agent-automations')) {
      return {
        items: [{
          id: 'rule-1',
          name: 'Daily Check',
          trigger: 'daily',
          time: '09:00',
          instructions: 'Check overdue orders',
          enabled: true,
          version: 1,
          runs: [{ at: '2026-12-28T01:00:00Z', taskId: 'task-1', detail: 'done' }],
        }],
      };
    }
    return { item: { id: 'task-new' } };
  }),
}));
vi.mock('../runtime/auth', () => {
  const session = () => ({
    user: env.user,
    sessionKey: env.sessionKey,
    localMode: env.localMode,
    platformOperator: env.platformOperator,
    hasPermission: (p: string) => env.permissions.has(p),
    hasRole: (r: string) => env.roles.has(r),
    canAccessView: (view: View) => !env.deniedViews.has(view),
  });
  return { useMistSession: session, useOptionalMistSession: session };
});
vi.mock('../runtime/reviews', () => ({ useOptionalMistReviews: () => null }));
vi.mock('../runtime/marketQuotes', () => ({ useMarketQuotes: () => null }));
vi.mock('./modules/ModuleWorkbench', async (importOriginal) => {
  const mod = await importOriginal<typeof import('./modules/ModuleWorkbench')>();
  return {
    ...mod,
    downloadModuleCsv: (filename: string, headers: string[], rows: unknown[][]) => {
      env.csvCalls.push({ filename, headers, rows });
    },
  };
});

import { PricingPage } from './modules/PricingPage';
import { BaseDataImportButton } from './modules/BaseDataImport';
import { ProductProfile, productReferences } from './modules/ProductParts';
import { XiaozhuAutomations } from './modules/XiaozhuAutomations';
import { dayKey, dayLabel } from './modules/XiaozhuThread';
import { downloadQcEvidence } from '../../../../services/qcProfessionalService';
import { apiService } from '../../../../services/apiService';
import * as authService from '../../../../services/authService';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;
let ctx: MistContext;
const go = vi.fn();

const setVal = async (el: HTMLInputElement | HTMLTextAreaElement, value: string) => {
  await act(async () => {
    const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, 'value')!.set!.call(el, value);
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
  });
};

function Harness({
  route = { view: 'pricing' },
  children,
}: {
  route?: Route;
  children: React.ReactNode;
}) {
  const ctrl = usePageNavigationController();
  return (
    <MistRoot theme="light">
      <ToastProvider>
        <PageNavigationGuardContext.Provider value={ctrl.register}>
          <Nav.Provider value={{ route, go, back: vi.fn(), openAI: vi.fn(), openManual: vi.fn() } as any}>
            {children}
          </Nav.Provider>
        </PageNavigationGuardContext.Provider>
      </ToastProvider>
    </MistRoot>
  );
}

beforeEach(() => {
  setInterfaceLanguage('zh-CN');
  let seq = 0;
  ctx = { id: () => `al1-${++seq}`, actorName: 'AL1 Tester', actorId: 'user-al1', now: '2026-12-28T02:00:00.000Z' };
  env.state = createMistState(ctx, 'empty');
  env.workspace = {
    id: 'ws-al1',
    name: 'AL1 Demo Co',
    revision: 1,
    ownerId: 'user-al1',
    access: { companyLibrary: true, hidden: [] },
    members: [{ id: 'user-al1', name: 'AL1 Tester', active: true }],
  };
  env.loading = false;
  env.saving = false;
  env.pending = null;
  env.pendingCreate = null;
  env.error = '';
  env.permissions = new Set();
  env.roles = new Set();
  env.deniedViews = new Set();
  env.csvCalls = [];
  env.apiCalls = [];
  env.run.mockReset().mockResolvedValue({ revision: 2, result: {} });
  env.refresh.mockReset().mockResolvedValue(undefined);
  go.mockReset();
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => { root.unmount(); });
  host.remove();
  vi.restoreAllMocks();
});

describe('Wave AL1 — child unsaved guard proxies, masked CSV export, view gates, date safety, and safe blob download', () => {
  it('AL1-03 & AL1-10: PricingPage guards leaving dirty params sub-tab and masks cost/profit columns in snapshot CSV export', async () => {
    env.permissions = new Set(['pricing:read', 'pricing:write', 'pricing:admin']);
    env.state!.platform.pricing.push({
      id: 'pr-masked-1',
      orderId: 'ord-1',
      createdAt: '2026-12-28T01:00:00Z',
      purchaseCostCny: 88,
      refundRate: 13,
      currency: 'USD',
      exchangeRate: 7.2,
      profitMargin: 25,
      commissionRate: 2,
      netUsdCost: 10.5,
      profitAmount: 2.6,
      commissionAmount: 0.25,
      finalUnitPrice: 13.35,
      basis: 'Demo quote basis',
      costMasked: true,
      profitMasked: true,
      params: { id: 'pp-1', version: 1, family: 'garment', effectiveFrom: '2026-01-01', profitMargin: 20, commissionRate: 2, profitMasked: true },
    } as any);

    // 1. Verify masked CSV export on snapshots tab
    await act(async () => {
      root.render(
        <Harness route={{ view: 'pricing', section: 'snapshots' }}>
          <PricingPage />
        </Harness>,
      );
    });
    const exportBtn = Array.from(host.querySelectorAll('button')).find(b => b.textContent?.includes('导出记录'));
    expect(exportBtn).toBeTruthy();
    await act(async () => { exportBtn!.click(); });
    expect(env.csvCalls).toHaveLength(1);
    const row = env.csvCalls[0].rows[0];
    expect(row[3]).toBe('已隐藏'); // purchaseCostCny
    expect(row[7]).toBe('已隐藏'); // profitMargin
    expect(row[9]).toBe('已隐藏'); // netUsdCost
    expect(row[10]).toBe('已隐藏'); // profitAmount
    expect(row[15]).toBe('已隐藏'); // params.profitMargin

    // 2. Switch to params tab, edit a field, then try switching back to snapshots -> must trigger unsaved dialog instead of unmounting
    const paramsTab = Array.from(host.querySelectorAll('button')).find(b => b.textContent?.includes('标准参数'));
    expect(paramsTab).toBeTruthy();
    await act(async () => { paramsTab!.click(); });
    const numInput = host.querySelector('input[aria-label="标准成本加成率"]') as HTMLInputElement | null;
    expect(numInput).toBeTruthy();
    await setVal(numInput!, '22');
    const snapshotsTab = Array.from(host.querySelectorAll('button')).find(b => b.textContent?.includes('参数快照'));
    expect(snapshotsTab).toBeTruthy();
    await act(async () => { snapshotsTab!.click(); });
    expect(document.body.textContent).toContain('离开此页面');
  });

  it('AL1-09: BaseDataImportButton enforces import write permission and gates Xiaozhu handoff on View.Assistant', async () => {
    // Missing relations:write -> hides trigger button
    env.permissions = new Set(['ai:chat']);
    await act(async () => {
      root.render(
        <Harness route={{ view: 'crm' }}>
          <BaseDataImportButton kind="customer" />
        </Harness>,
      );
    });
    expect(host.querySelector('button')).toBeNull();

    // With relations:write + ai:chat, but View.Assistant denied -> trigger renders, AI handoff button stays hidden
    env.permissions = new Set(['relations:write', 'ai:chat']);
    env.deniedViews = new Set([View.Assistant]);
    await act(async () => {
      root.render(
        <Harness route={{ view: 'crm' }}>
          <BaseDataImportButton kind="customer" />
        </Harness>,
      );
    });
    const openBtn = host.querySelector('button');
    expect(openBtn).toBeTruthy();
    await act(async () => { openBtn!.click(); });
    expect(document.querySelector('[data-base-import-xiaozhu]')).toBeNull();
  });

  it('AL1-11: productReferences and ProductProfile gate cross-module navigation on canAccessView without hiding buttons', async () => {
    const product = { id: 'p-1', sku: 'SKU-1', name: 'Cotton Shirt', category: 'garment', unit: '件', currency: 'USD', status: 'active', specs: {} } as any;
    const market = {
      quotations: [{ id: 'q-1', code: 'QT-1', status: 'Sent', updatedAt: '2026-12-28T00:00:00Z', lines: [{ productId: 'p-1' }] }],
      suppliers: [],
      products: [product],
    } as any;
    const orders = [{ id: 'o-1', code: 'SO-1', createdAt: '2026-12-28T00:00:00Z', state: '生产中' }];
    const orderLines = [{ orderId: 'o-1', style: 'SKU-1' }];

    const deniedRefs = productReferences(product, market, orders, orderLines, go, { canOpenQuotations: false, canOpenOrders: false });
    expect(deniedRefs).toHaveLength(2);
    expect(deniedRefs.every(r => r.open === undefined)).toBe(true);

    env.permissions = new Set(['products:write', 'orders:write', 'quotations:write', 'procurement:write']);
    env.deniedViews = new Set([View.Development, View.Orders, View.Quotations]);
    await act(async () => {
      root.render(
        <Harness route={{ view: 'products' }}>
          <ProductProfile product={product} />
        </Harness>,
      );
    });
    const redevBtn = Array.from(host.querySelectorAll('button')).find(b => b.textContent?.includes('再次开发')) as HTMLButtonElement | undefined;
    const reorderBtn = Array.from(host.querySelectorAll('button')).find(b => b.textContent?.includes('复购下单')) as HTMLButtonElement | undefined;
    const quoteBtn = Array.from(host.querySelectorAll('button')).find(b => b.textContent?.includes('加入报价')) as HTMLButtonElement | undefined;
    expect(redevBtn?.disabled).toBe(true);
    expect(reorderBtn?.disabled).toBe(true);
    expect(quoteBtn?.disabled).toBe(true);
  });

  it('AL1-12: XiaozhuAutomations suppresses assistant navigation when View.Assistant is denied', async () => {
    env.deniedViews = new Set([View.Assistant]);
    await act(async () => {
      root.render(
        <Harness route={{ view: 'cockpit' }}>
          <XiaozhuAutomations open onClose={vi.fn()} workspaceId="ws-al1" scopeKey="al1" canChat={false} />
        </Harness>,
      );
    });
    await act(async () => { await Promise.resolve(); await Promise.resolve(); });
    const viewButtons = Array.from(document.querySelectorAll('button')).filter(b => b.textContent?.trim() === '查看');
    expect(viewButtons).toHaveLength(0);
  });

  it('AL1-14: XiaozhuThread dayKey and dayLabel handle malformed ISO dates and invalid now without throwing', () => {
    expect(dayKey('')).toBe('');
    expect(dayKey('not-a-date')).toBe('');
    expect(dayLabel('not-a-date')).toBe('—');
    expect(() => dayLabel('2026-12-28T02:00:00Z', new Date('invalid'))).not.toThrow();
    expect(dayLabel('2026-12-28T02:00:00Z', new Date('invalid'))).not.toContain('Invalid');
  });

  it('AL1-15: downloadQcEvidence sanitizes filename, mounts anchor safely, and defers ObjectURL revocation', async () => {
    vi.useFakeTimers();
    try {
      const payload = new Uint8Array([1, 2, 3, 4]);
      const digestBuf = await crypto.subtle.digest('SHA-256', payload);
      const sha256 = [...new Uint8Array(digestBuf)].map(b => b.toString(16).padStart(2, '0')).join('');

      vi.spyOn(authService, 'getAuthState').mockReturnValue({ user: { id: 'u-1' } } as any);
      vi.spyOn(apiService, 'getStoredConfig').mockReturnValue({ cloudEndpoint: 'https://bambook.sylway.cloud' } as any);
      vi.spyOn(apiService, 'getAuthHeaders').mockReturnValue({ Authorization: 'Bearer test' });
      vi.spyOn(globalThis, 'fetch').mockResolvedValue({
        ok: true,
        blob: async () => new Blob([payload], { type: 'application/pdf' }),
      } as any);

      const createUrl = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:qc-evidence-1');
      const revokeUrl = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
      let clickedDownload = '';
      let wasConnected = false;
      vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
        clickedDownload = this.download;
        wasConnected = this.isConnected;
      });

      await downloadQcEvidence('rep-1', {
        id: 'f-1',
        name: '../../bad\x00/report.pdf',
        mimeType: 'application/pdf',
        size: payload.byteLength,
        sha256,
        uploadedBy: 'u-1',
        uploadedAt: '2026-12-28T00:00:00Z',
        sourceKind: 'assignment',
        sourceId: 'a-1',
        sourceFingerprint: 'fp-1',
      });

      expect(createUrl).toHaveBeenCalledTimes(1);
      expect(wasConnected).toBe(true);
      expect(clickedDownload).not.toContain('/');
      expect(clickedDownload).not.toContain('\x00');
      expect(clickedDownload).toMatch(/\.pdf$/);
      // Anchor cleaned up immediately, ObjectURL NOT synchronously revoked
      expect(document.querySelector('a[href="blob:qc-evidence-1"]')).toBeNull();
      expect(revokeUrl).not.toHaveBeenCalled();

      vi.advanceTimersByTime(1000);
      expect(revokeUrl).toHaveBeenCalledWith('blob:qc-evidence-1');
    } finally {
      vi.useRealTimers();
    }
  });
});
