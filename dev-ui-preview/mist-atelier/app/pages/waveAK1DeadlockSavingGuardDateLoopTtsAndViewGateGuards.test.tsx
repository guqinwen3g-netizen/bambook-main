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
import { addCalendarMonths, expandRepeatsWithMeta } from '../runtime/derivedCalendar';
import { mistMyWork } from '../runtime/workQueue';

const env = vi.hoisted(() => ({
  state: null as MistState | null,
  workspace: {
    id: 'ws-ak1',
    name: 'AK1 Demo Co',
    revision: 1,
    ownerId: 'user-ak1',
    access: { companyLibrary: true, hidden: [] },
    members: [{ id: 'user-ak1', name: 'AK1 Tester', active: true }],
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
  user: { id: 'user-ak1', displayName: 'AK1 Tester', companyId: 'co-ak1' },
  sessionKey: 'ak1-session',
  localMode: true,
  platformOperator: false,
  permissions: new Set<string>(),
  roles: new Set<string>(),
  deniedViews: new Set<View>(),
  aiProvidersApi: {
    list: vi.fn().mockResolvedValue({ providers: [] }),
  },
}));

vi.mock('../runtime/workspace', () => ({
  useMistWorkspace: () => env,
  useOptionalMistWorkspace: () => env,
  mistApiRequest: vi.fn().mockResolvedValue({ providers: [] }),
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
vi.mock('../runtime/organizationContext', () => ({
  useOrganizationContext: () => ({ departments: [], teams: [], roles: [], loading: false, error: '', refresh: vi.fn() }),
}));
vi.mock('../runtime/platformAiProviders', () => ({
  platformAiProvidersApi: {
    list: (...args: any[]) => env.aiProvidersApi.list(...args),
    create: vi.fn(),
    update: vi.fn(),
    remove: vi.fn(),
    reorder: vi.fn(),
    test: vi.fn(),
  },
}));

import { QcDispositionPanel } from './modules/QcDispositionPanel';
import { FollowUpPanel } from './CustomerRelations';
import { reportSheet } from './modules/ReportSchedules';
import { plusWorkdays } from './modules/SourcingRequests';
import { LocalAdminPanel } from './modules/LocalAdminPanel';
import { SourceLink } from './modules/fulfillmentKit';
import { ManualSampleLinksView } from './modules/SampleManualLinks';
import { FabricCandidates } from './FabricCandidates';
import { LinkedEmailsBlock } from './modules/LinkedEmailsBlock';
import { AccountPage } from './AccountPage';
import { ttsService } from '../../../../services/ttsService';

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
  route = { view: 'cockpit' },
  onGuardReady,
  children,
}: {
  route?: Route;
  onGuardReady?: (ctrl: ReturnType<typeof usePageNavigationController>) => void;
  children: React.ReactNode;
}) {
  const ctrl = usePageNavigationController();
  React.useEffect(() => { onGuardReady?.(ctrl); }, [ctrl, onGuardReady]);
  return (
    <MistRoot>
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
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  let seq = 0;
  ctx = { id: () => `ak1-${++seq}`, actorName: 'AK1 Tester', actorId: 'user-ak1', now: '2026-12-28T02:00:00.000Z' };
  env.state = createMistState(ctx, 'empty');
  env.workspace = {
    id: 'ws-ak1',
    name: 'AK1 Demo Co',
    revision: 1,
    ownerId: 'user-ak1',
    access: { companyLibrary: true, hidden: [] },
    members: [{ id: 'user-ak1', name: 'AK1 Tester', active: true }],
  };
  env.loading = false;
  env.saving = false;
  env.pending = null;
  env.pendingCreate = null;
  env.error = '';
  env.localMode = true;
  env.permissions = new Set();
  env.roles = new Set();
  env.deniedViews = new Set();
  env.run.mockReset().mockResolvedValue({ revision: 2, result: {} });
  env.refresh.mockReset().mockResolvedValue(undefined);
  env.aiProvidersApi.list.mockReset().mockResolvedValue({ providers: [] });
  go.mockReset();
});

afterEach(async () => {
  ttsService.stop();
  await act(async () => { root.unmount(); });
  host.remove();
  vi.restoreAllMocks();
});

describe('Wave AK1 — deadlock/saving-revocation guards, date safety, TTS reset, and cross-module view gates', () => {
  it('AK1-01: QcDispositionPanel keeps dialog mounted during in-flight save if open flips false, then cleanly releases once idle', async () => {
    let resolveRun!: (v: any) => void;
    env.run.mockImplementation(() => new Promise(res => { resolveRun = res; }));
    env.state!.fulfillment.qcReports.push({
      id: 'rep-1',
      taskId: 'qc-1',
      result: 'reject',
      at: '2026-12-27T01:00:00Z',
      summary: 'defect',
      defects: [],
      fileIds: [],
    } as any);
    const makeTask = (taskState: 'blocked' | 'reported') => ({
      id: 'qc-1',
      code: 'QC-1',
      kind: 'production',
      factory: 'Demo Factory',
      state: taskState,
      reportIds: ['rep-1'],
      source: { kind: 'orderLine', orderId: 'ord-1', lineId: 'ln-1', productionId: 'pr-1' },
    } as any);

    let ctrl!: ReturnType<typeof usePageNavigationController>;
    const renderPanel = async (taskState: 'blocked' | 'reported', canDispose: boolean) => {
      await act(async () => {
        root.render(
          <Harness onGuardReady={c => { ctrl = c; }}>
            <QcDispositionPanel state={env.state!} task={makeTask(taskState)} canDispose={canDispose} locked={false} />
          </Harness>,
        );
      });
    };

    await renderPanel('blocked', true);
    const startBtn = Array.from(document.querySelectorAll('button')).find(b => b.textContent?.includes('选择处置方式'));
    expect(startBtn).toBeTruthy();
    await act(async () => { startBtn!.click(); });

    const noteArea = document.querySelector('textarea') as HTMLTextAreaElement;
    expect(noteArea).toBeTruthy();
    await setVal(noteArea, '返工说明');
    expect(ctrl.hasGuard()).toBe(true);

    const submitBtn = Array.from(document.querySelectorAll('button')).find(b => b.textContent?.trim() === '保存');
    expect(submitBtn).toBeTruthy();
    await act(async () => { submitBtn!.click(); });
    expect(env.run).toHaveBeenCalledTimes(1);

    // While save is still in-flight, flip task.state='reported' (open=false) & canDispose=false: dialog must stay mounted (no early return)
    await renderPanel('reported', false);
    expect(document.querySelector('[role="dialog"]')).toBeTruthy();

    // Settle save with success -> form clears and unsaved guard releases cleanly
    await act(async () => { resolveRun({ revision: 2, result: {} }); });
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(ctrl.hasGuard()).toBe(false);
  });

  it('AK1-05: FollowUpPanel preserves open dialog while saving during revocation and closes once idle', async () => {
    const customer = { id: 'cust-1', name: 'Demo Buyer', currency: 'USD', ownerId: 'user-ak1' } as any;
    const renderFollowUp = async (can: boolean, saving: boolean) => {
      env.saving = saving;
      await act(async () => {
        root.render(
          <Harness>
            <FollowUpPanel customer={customer} state={env.state!} can={can} />
          </Harness>,
        );
      });
    };

    await renderFollowUp(true, false);
    const openBtn = Array.from(document.querySelectorAll('button')).find(b => b.textContent?.includes('记录跟进'));
    expect(openBtn).toBeTruthy();
    await act(async () => { openBtn!.click(); });
    expect(document.querySelector('[role="dialog"]')).toBeTruthy();

    // Mid-save revocation keeps dialog mounted
    await renderFollowUp(false, true);
    expect(document.querySelector('[role="dialog"]')).toBeTruthy();

    // Once saving finishes and still no permission, dialog closes
    await renderFollowUp(false, false);
    expect(document.querySelector('[role="dialog"]')).toBeNull();
  });

  it('AK1-06: reportSheet orderMargin blanks cost on dataerror rows with purchases instead of exporting 0', () => {
    const state = env.state!;
    state.orders.push({
      id: 'ord-mix',
      code: 'SO-MIX-1',
      customerId: 'c1',
      customer: 'Demo Buyer',
      currency: 'USD',
      amount: 1000,
      status: 'active',
      createdAt: '2026-12-01T00:00:00Z',
    } as any);
    state.fulfillment.purchases.push({
      id: 'po-mix',
      code: 'PO-MIX-1',
      orderId: 'ord-mix',
      lineId: 'ln-mix',
      currency: 'CNY',
      amount: 500,
      status: 'approved',
      createdAt: '2026-12-02T00:00:00Z',
    } as any);

    const sheet = reportSheet(state, 'margin', '2026-12-28');
    const row = sheet.rows.find(r => r[0] === 'SO-MIX-1');
    expect(row).toBeTruthy();
    // headers: ['订单', '客户', '币种', '销售收入', '采购成本', '毛利', '毛利率%']
    expect(row![4]).toBe('');
    expect(row![5]).toBe('');
    expect(row![6]).toBe('');
  });

  it('AK1-07 & AK1-08: plusWorkdays, addCalendarMonths, expandRepeatsWithMeta, and mistMyWork stay finite and crash-free on malformed dates', () => {
    expect(plusWorkdays('not-a-date', 5)).toBe('');
    expect(plusWorkdays('2026-02-31', 5)).toBe('');
    expect(plusWorkdays('2026-12-28', Number.NaN)).toBe('2026-12-28');
    expect(plusWorkdays('2026-12-28', 0)).toBe('2026-12-28');
    expect(plusWorkdays('2026-12-28', 5)).toBe('2027-01-04');
    // Bounded upper loop even on huge n
    expect(plusWorkdays('2026-12-28', 100000)).toMatch(/^\d{4}-\d{2}-\d{2}$/);

    expect(addCalendarMonths('not-a-date', 1)).toBe('');
    expect(addCalendarMonths('2026-01-31', Number.NaN)).toBe('');
    expect(addCalendarMonths('2026-01-31', 1)).toBe('2026-02-28');

    const expanded = expandRepeatsWithMeta([
      { id: 'ev-bad', title: 'Bad', date: '2026-02-31', time: '09:00', note: '', repeat: { every: 'month', until: '2026-12-31' } } as any,
    ]);
    expect(expanded.events).toHaveLength(1);

    expect(() => mistMyWork(env.state!, { canRead: () => true, me: 'user-ak1', today: 'invalid-date' })).not.toThrow();
  });

  it('AK1-09: LocalAdminPanel guards leaving dirty Platform AI tab while keeping local-form tab switches unblocked', async () => {
    env.roles = new Set(['owner']);
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ supportsApi: true, api: { providers: [], order: [] }, env: [], chatgpt: null }),
    } as any);
    try {
      await act(async () => {
        root.render(
          <Harness>
            <LocalAdminPanel />
          </Harness>,
        );
      });

      // Edit company profile -> switch to export tab stays unblocked
      const legalInput = host.querySelector('input[aria-label="中文全称"]') as HTMLInputElement;
      if (legalInput) {
        await setVal(legalInput, 'Demo Apparel Ltd');
      }
      const exportTab = Array.from(host.querySelectorAll('button')).find(b => b.textContent?.includes('出口与收款'));
      expect(exportTab).toBeTruthy();
      await act(async () => { exportTab!.click(); });
      expect(host.textContent).toContain('出口与收款资料');

      // Switch to AI tab, open add-provider editor and type -> switching back to 公司抬头 must prompt unsaved guard
      const aiTab = Array.from(host.querySelectorAll('button')).find(b => b.textContent?.includes('平台 AI 模型'));
      expect(aiTab).toBeTruthy();
      await act(async () => { aiTab!.click(); });
      await act(async () => { await Promise.resolve(); await Promise.resolve(); });
      const addBtn = Array.from(host.querySelectorAll('button')).find(b => b.textContent?.includes('添加 API 服务'));
      expect(addBtn).toBeTruthy();
      await act(async () => { addBtn!.click(); });
      const nameInput = document.querySelector('[role="dialog"] input') as HTMLInputElement | null;
      expect(nameInput).toBeTruthy();
      await setVal(nameInput!, 'Temp Provider');
      const companyTab = Array.from(host.querySelectorAll('button')).find(b => b.textContent?.includes('公司抬头'));
      await act(async () => { companyTab!.click(); });
      expect(document.body.textContent).toContain('离开此页面');
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it('AK1-11: ttsService.speakCustom resets _isPlaying when trailing chunks fail after earlier chunks play', async () => {
    const sources: Array<{ onended: ((ev?: any) => void) | null; start: any; connect: any; buffer: any }> = [];
    const fakeCtx = {
      state: 'running',
      currentTime: 0,
      destination: {},
      resume: vi.fn().mockResolvedValue(undefined),
      createBufferSource: () => {
        const s = { buffer: null, onended: null as any, connect: vi.fn(), start: vi.fn(), stop: vi.fn() };
        sources.push(s);
        return s;
      },
      createGain: () => ({
        gain: { setValueAtTime: vi.fn(), exponentialRampToValueAtTime: vi.fn() },
        connect: vi.fn(),
      }),
    } as any;

    vi.spyOn(ttsService as any, '_initAudioContext').mockReturnValue(fakeCtx);
    vi.spyOn(ttsService as any, 'resume').mockResolvedValue(undefined);
    vi.spyOn(ttsService as any, '_segmentText').mockReturnValue(['chunk-1', 'chunk-2']);
    let calls = 0;
    vi.spyOn(ttsService as any, '_fetchTtsAudio').mockImplementation(async () => {
      calls += 1;
      if (calls === 1) return { duration: 0.5, sampleRate: 16000, length: 8000, getChannelData: () => new Float32Array(8000) } as any;
      throw new Error('HTTP 500');
    });
    const prevUrl = ttsService.customBaseUrl;
    ttsService.customBaseUrl = '/api/tts';
    try {
      await ttsService.speakCustom('first sentence. second sentence.');
      expect(sources).toHaveLength(1);
      expect((ttsService as any)._isPlaying).toBe(true);
      sources[0].onended?.();
      expect((ttsService as any)._isPlaying).toBe(false);
    } finally {
      ttsService.customBaseUrl = prevUrl;
    }
  });

  it('AK1-12, AK1-14, AK1-15: cross-module links degrade cleanly and AccountPage suppresses unauthorized assistant redirect', async () => {
    const state = env.state!;
    state.orders.push({ id: 'o-1', code: 'SO-1', customerId: 'c-1', customer: 'Buyer A', currency: 'USD', amount: 100 } as any);
    state.orderLines.push({ id: 'l-1', orderId: 'o-1', style: 'ST-1', name: 'Tee' } as any);
    state.customers.push({ id: 'c-1', name: 'Buyer A', currency: 'USD' } as any);
    state.market.products.push({ id: 'p-1', sku: 'FAB-1', name: 'Cotton Twill', category: 'fabric', status: 'active' } as any);
    state.market.suppliers.push({ id: 's-1', name: 'Mill One', status: 'active' } as any);
    state.email = {
      accounts: [{ id: 'acc-1', address: 'sales@demo.test', removed: false }],
      messages: [{
        id: 'm-1',
        folder: 'inbox',
        read: false,
        subject: 'Sample Quote Inquiry',
        at: '2026-12-28T01:00:00Z',
        from: { name: 'Buyer A', address: 'buyer@demo.test' },
        to: [],
        links: [{ kind: 'customer', id: 'c-1' }],
      }],
    } as any;

    env.permissions = new Set(['emails:read', 'emails:write', 'crm:read', 'relations:read', 'suppliers:read', 'procurement:write']);
    env.deniedViews = new Set([View.Orders, View.Products, View.Suppliers, View.CRM, View.Relations, View.Procurement, View.Emails, View.Assistant]);

    await act(async () => {
      root.render(
        <Harness route={{ view: 'account', section: 'agents' }}>
          <SourceLink source={{ kind: 'orderLine', orderId: 'o-1', lineId: 'l-1' }} />
          <ManualSampleLinksView
            state={state}
            sample={{ id: 'smp-1', source: { kind: 'manual', description: 'M' }, manualLinks: { productId: 'p-1', customerId: 'c-1', supplierId: 's-1' } } as any}
          />
          <FabricCandidates
            state={state}
            rows={[]}
            saved={[{ id: 'fc-1', supplierId: 's-1', supplier: 'Mill One', productId: 'p-1', article: 'FAB-1', price: '12', currency: 'CNY', moq: '300', leadDays: '10', note: '' }]}
            chosen="fc-1"
            confirmedId="fc-1"
            readOnly
            onChange={vi.fn()}
            onChoose={vi.fn()}
            go={go}
          />
          <LinkedEmailsBlock state={state} link={{ kind: 'customer', id: 'c-1' }} />
          <AccountPage />
        </Harness>,
      );
    });

    // No clickable TextLink buttons for denied views, no RFQ button, no compose button, no auto-redirect to assistant
    const clickableLinks = Array.from(host.querySelectorAll('button.mist-link'));
    expect(clickableLinks).toHaveLength(0);
    expect(host.textContent).not.toContain('向供应商询价');
    expect(host.textContent).not.toContain('写邮件');
    expect(host.textContent).toContain('Sample Quote Inquiry');
    expect(host.textContent).toContain('Mill One');
    expect(host.textContent).toContain('Cotton Twill');
    expect(go).not.toHaveBeenCalledWith('assistant', expect.anything(), expect.anything());
  });
});
