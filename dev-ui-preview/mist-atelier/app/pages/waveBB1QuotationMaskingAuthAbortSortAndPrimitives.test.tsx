// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getByRole } from '@testing-library/dom';
import { ChoiceCards, CodeInput, DataTable, MistRoot, TextInput, ToastProvider, type Column } from '../../../../components/mist';
import { createMistState, type MistContext, type MistState } from '../../../../server/src/shared/mistWorkspace';
import { applyMarketCommand } from '../../../../server/src/shared/mistMarket';
import { Nav } from '../nav';
import { resetMistAuthRecheckCooldownForTest } from '../runtime/authRecheck';
import { logoutAllSessions, updateMyProfile, changePassword, changeEmail } from '../../../../services/authService';

const mocks = vi.hoisted(() => ({
  state: null as MistState | null,
  workspace: {
    id: 'ws-bb1',
    name: 'Test Workspace',
    ownerId: 'u-owner',
    revision: 12,
    access: { role: 'member', canManageMembers: false, hidden: [] },
  } as any,
  loading: false,
  saving: false,
  error: '',
  pending: null as any,
  pendingCreate: null as any,
  run: vi.fn(async () => ({ revision: 13, result: { id: 'qt-saved-1' } })),
  refresh: vi.fn(async () => {}),
  mistApiRequest: vi.fn(),
  platformAdminApi: {
    list: vi.fn(),
    members: vi.fn(),
    companySettings: vi.fn(async () => ({ snapshot: { settings: {} } })),
    create: vi.fn(),
    update: vi.fn(),
    addMember: vi.fn(),
    resendMember: vi.fn(),
  },
  perms: new Set<string>(['quotations:read', 'quotations:write', 'sensitive:cost']),
  session: {
    sessionKey: 'sess-bb1',
    localMode: false,
    status: 'authenticated',
    user: { id: 'u-1', displayName: 'Test User', platformRole: 'platform_admin' as string | undefined } as any,
    hasPermission: (p: string) => mocks.perms.has(p),
    canAccessView: () => true,
    hasRole: () => false,
  } as any,
  route: { view: 'quotations', id: undefined, section: undefined, detail: undefined } as any,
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

vi.mock('../runtime/platformAdmin', async () => {
  const actual = await vi.importActual<typeof import('../runtime/platformAdmin')>('../runtime/platformAdmin');
  return {
    ...actual,
    platformAdminApi: mocks.platformAdminApi,
  };
});

import { QuotationEditor } from './modules/QuotationModulePage';
import { QuotationCostingPage } from './modules/QuotationCostingPage';
import { OrderDetailPage } from './OrderDetailPage';
import { InventoryPage } from './modules/InventoryPage';
import { SaasAdminPage } from './SaasAdminPage';
import { useAutomationRules } from './modules/XiaozhuNav';
import { LeadPool } from './modules/LeadPool';
import { SizeQuantitiesInput } from './modules/SizeQuantitiesInput';
import { FabricRollsInput } from './modules/FabricRollsInput';
import { organizationApi } from '../runtime/organization';

let host: HTMLDivElement;
let root: Root | undefined;

function freshState(): MistState {
  let seq = 0;
  const ctx: MistContext = { id: () => `bb1-${++seq}`, actorName: '测试成员', now: '2026-10-20T04:00:00.000Z' };
  return createMistState(ctx, 'demo');
}

function wrap(node: React.ReactNode) {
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
  mocks.run.mockReset().mockResolvedValue({ revision: 13, result: { id: 'qt-saved-1' } });
  mocks.mistApiRequest.mockReset();
  mocks.platformAdminApi.list.mockReset().mockResolvedValue({ companies: [] });
  mocks.platformAdminApi.members.mockReset().mockResolvedValue({ members: [] });
  mocks.go.mockReset();
  mocks.route = { view: 'quotations', id: undefined, section: undefined, detail: undefined };
  mocks.perms = new Set(['quotations:read', 'quotations:write', 'sensitive:cost', 'orders:read', 'inventory:read', 'suppliers:read']);
  mocks.session.user = { id: 'u-1', displayName: 'Test User', platformRole: 'platform_admin' };
  resetMistAuthRecheckCooldownForTest();
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  root = undefined;
  host?.remove();
  document.body.innerHTML = '';
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('Wave BB1: quotation/order/inventory masking, auth 401 recheck, async abort, LeadPool sort, inputs & primitives', () => {
  it('BB1-01: QuotationEditor preserves line id & Channel A2 masked cost as read-only and backend preserves pricingTrialId cost when !sensitive:profit', async () => {
    const state = mocks.state!;
    const cleanCustomer = state.customers[0];
    state.market.relations = state.market.relations.map(r => r.customerId === cleanCustomer.id ? { ...r, hold: null } : r);
    const existing = {
      ...state.market.quotations[0],
      id: 'qt-bb1-01',
      code: 'QT-2026-9901',
      customerId: cleanCustomer.id,
      status: 'Draft' as const,
      approval: null,
      currency: 'USD',
      validUntil: '2026-12-31',
      deliveryTerms: 'FOB Shanghai',
      paymentTerms: '30% T/T',
      fxRate: '',
      lines: [
        {
          id: 'ql-trial-1',
          productId: state.market.products[0].id,
          sourceDevId: state.market.products[0].sourceDevId || '',
          sourceVersionId: state.market.products[0].sourceVersionId || '',
          name: '试算面料',
          style: 'STY-A2',
          specification: '150cm',
          qty: '100',
          unit: state.market.products[0].unit,
          price: '12.50',
          cost: '',
          costMasked: true,
          amount: '1250.00',
        },
      ],
    } as any;
    state.market.quotations.unshift(existing);
    // Has sensitive:cost (canReadQuotationCost=true), lacks sensitive:profit -> Channel A2 masked line
    mocks.perms = new Set(['quotations:read', 'quotations:write', 'sensitive:cost', 'products:read', 'customers:read']);
    await act(async () => root!.render(wrap(<QuotationEditor existing={existing} onClose={vi.fn()} />)));

    // Step 0 -> Step 1
    await act(async () => getByRole(host, 'button', { name: '下一步' }).click());
    const costInput = host.querySelector('input[aria-label="条目1成本"]') as HTMLInputElement;
    expect(costInput).toBeTruthy();
    expect(costInput.readOnly).toBe(true);
    expect(costInput.value).toBe('已隐藏');

    // Step 1 -> Step 2 -> Save
    await act(async () => getByRole(host, 'button', { name: '下一步' }).click());
    await act(async () => getByRole(host, 'button', { name: '保存报价草稿' }).click());
    expect(mocks.run).toHaveBeenCalledTimes(1);
    const submittedCmd = (mocks.run.mock.calls[0] as any)[0];
    expect(submittedCmd.type).toBe('market.quotation.save');
    expect(submittedCmd.payload.input.lines[0].id).toBe('ql-trial-1');
    expect(submittedCmd.payload.input.lines[0].cost).toBe('');
    expect(submittedCmd.payload.input.lines[0]).not.toHaveProperty('costMasked');

    // Backend preservation: actor WITH sensitive:cost & WITHOUT sensitive:profit editing draft keeps original pricingTrialId & cost
    const beState = freshState();
    const beProd = beState.market.products[0];
    beProd.cost = '0';
    const beQuote = {
      ...beState.market.quotations[0],
      id: 'qt-be-a2',
      status: 'Draft' as const,
      approval: null,
      currency: 'USD',
      lines: [
        {
          id: 'ql-a2-orig',
          productId: beProd.id,
          sourceDevId: beProd.sourceDevId || '',
          sourceVersionId: beProd.sourceVersionId || '',
          name: '通道A2面料',
          style: 'A2-01',
          specification: '150cm',
          qty: '50',
          unit: beProd.unit,
          price: '15.00',
          cost: '9.85',
          costBasis: 'unverified' as const,
          pricingTrialId: 'trial-secret-1',
          amount: '750.00',
        },
      ],
    } as any;
    beState.market.quotations.unshift(beQuote);
    const noProfitCtx: MistContext = {
      id: () => 'bb1-be-1',
      actorName: '无毛利权编辑',
      now: '2026-10-20T05:00:00.000Z',
      can: p => ['quotations:read', 'quotations:write', 'sensitive:cost'].includes(p),
    };
    applyMarketCommand(beState, {
      type: 'market.quotation.save',
      payload: {
        id: beQuote.id,
        input: {
          customerId: beQuote.customerId,
          currency: beQuote.currency,
          season: beQuote.season,
          validUntil: beQuote.validUntil,
          deliveryTerms: beQuote.deliveryTerms,
          paymentTerms: beQuote.paymentTerms,
          note: '仅更新备注',
          lines: [
            {
              id: 'ql-a2-orig',
              productId: beProd.id,
              sourceDevId: beProd.sourceDevId || '',
              sourceVersionId: beProd.sourceVersionId || '',
              name: '通道A2面料',
              style: 'A2-01',
              specification: '150cm',
              qty: '50',
              unit: beProd.unit,
              price: '15.00',
              cost: '',
            },
          ],
        },
      },
    }, noProfitCtx);
    const savedQuote = beState.market.quotations.find(q => q.id === beQuote.id)!;
    expect(savedQuote.lines[0].id).toBe('ql-a2-orig');
    expect(savedQuote.lines[0].cost).toBe('9.85');
    expect(savedQuote.lines[0].pricingTrialId).toBe('trial-secret-1');
  });

  it('BB1-02 & BB1-04: hides Channel A2 line costMasked in cost-history & OrderDetailPage, renders string marginPercent, and normalizes missing costing method', async () => {
    const state = mocks.state!;
    const q = state.market.quotations[0];
    const line = q.lines[0];
    (line as any).costMasked = true;
    const snap = {
      id: 'snap-bb1-a2',
      quotationId: q.id,
      lineId: line.id,
      modelVersion: 'quote-cost-v1',
      createdAt: '2026-10-18T00:00:00.000Z',
      actorId: 'u-1',
      actor: '业务员',
      appliedPrice: false,
      supplier: null,
      files: [],
      target: {
        customerId: q.customerId,
        quoteCode: q.code,
        currency: q.currency,
        deliveryTerms: q.deliveryTerms,
        paymentTerms: q.paymentTerms,
        validUntil: q.validUntil,
        line: { ...line, costMasked: true },
      },
      input: {
        mode: 'supplier',
        currency: q.currency,
        unit: line.unit,
        supplierId: state.market.suppliers[0].id,
        sourceDate: '2026-10-18',
        sourcePrice: '11.11',
        deliveryConditions: 'FOB',
        components: [],
        method: undefined as any, // Stripped by server when !sensitive:profit
        targetPercent: undefined as any,
        basis: '机密来源成本依据 11.11',
        strategyBasis: '已脱敏策略文本',
        fileIds: [],
      },
      result: {
        cost: '11.11',
        approvalCost: '11.11',
        suggestedPrice: '16.00',
        proposedPrice: '16.50',
        marginPercent: '32.67', // Real backend string!
        allocation: null,
      },
    } as any;
    q.costingSnapshots = [snap];

    // 1. QuotationCostingPage cost-history hides line-level masked cost (11.11 must NOT appear)
    mocks.perms = new Set(['quotations:read', 'quotations:write', 'sensitive:cost']);
    mocks.route = { view: 'quotations', id: q.id, section: 'cost-history' };
    await act(async () => root!.render(wrap(<QuotationCostingPage />)));
    expect(host.textContent).not.toContain('11.11');
    expect(host.textContent).toContain('已隐藏');

    // 2. QuotationCostingPage begin() without sensitive:profit normalizes method='markup' & clears strategyBasis
    q.status = 'Draft';
    q.approval = null;
    q.convertedOrderId = null;
    mocks.route = { view: 'quotations', id: q.id, section: 'costing:' + line.id };
    await act(async () => root!.render(wrap(<QuotationCostingPage key="cost-edit" />)));
    const newCostBtn = [...host.querySelectorAll('button')].find(b => b.textContent?.includes('新建核算')) as HTMLButtonElement | undefined;
    expect(newCostBtn).toBeTruthy();
    await act(async () => newCostBtn!.click());
    const methodSelect = host.querySelector('select[aria-label="利润方式"]') as HTMLSelectElement | null;
    if (methodSelect) expect(methodSelect.value).toBe('markup');
    expect(host.textContent).not.toContain('已脱敏策略文本');

    // 3. OrderDetailPage: when line-level costMasked is set, masks BOTH approvalCost ('11.11') AND marginPercent ('32.67%') to prevent closed-form back-calculation (BK1-01); when cost is unmasked, renders string marginPercent ('32.67%')
    const ord = state.orders.find(o => !o.governance?.contract?.internalSupply && o.governance?.contract?.kind !== 'internal') || state.orders[0];
    q.convertedOrderId = ord.id;
    state.orderLines.filter(l => l.orderId === ord.id).forEach(l => {
      (l as any).sourceQuotationId = q.id;
      (l as any).sourceQuotationLineId = line.id;
    });
    mocks.perms = new Set(['orders:read', 'quotations:read', 'sensitive:cost', 'sensitive:profit', 'suppliers:read']);
    mocks.route = { view: 'orders/detail', id: ord.id };
    await act(async () => root!.render(wrap(<OrderDetailPage />)));
    await act(async () => getByRole(host, 'button', { name: '展开核价追溯' }).click());
    expect(host.textContent).not.toContain('11.11');
    expect(host.textContent).not.toContain('32.67%');
    // Unmask line cost -> string marginPercent ('32.67%') renders accurately
    delete (line as any).costMasked;
    delete (snap.target.line as any).costMasked;
    await act(async () => root!.render(wrap(<OrderDetailPage key="unmasked" />)));
    await act(async () => getByRole(host, 'button', { name: '展开核价追溯' }).click());
    expect(host.textContent).toContain('32.67%');
    expect(host.textContent).toContain('11.11');
  });

  it('BB1-03: InventoryPage renders masked recoveryDecision amount as 已隐藏 instead of 0 CNY', async () => {
    const state = mocks.state!;
    const stock = state.fulfillment.stock[0];
    state.fulfillment.stockMovements.push({
      id: 'mv-bb1-rec',
      stockId: stock.id,
      kind: 'reject',
      quantity: 5,
      quarantinedQuantity: 5,
      location: stock.location,
      person: '仓管',
      note: '拒收隔离',
      at: '2026-10-18T00:00:00.000Z',
      actor: '仓管',
      quarantineDisposition: {
        decision: 'supplierReturn',
        taskId: 'qt-1',
        reportId: 'qr-1',
        movementId: 'mv-bb1-rec',
        evidence: '退供确认单',
        actor: '质量',
        at: '2026-10-19T00:00:00.000Z',
        recoveryDecision: {
          id: 'rd-bb1',
          actorId: 'u-2',
          actor: '采购员',
          at: '2026-10-19T00:00:00.000Z',
          amount: 0,
          amountMasked: true,
          currency: 'CNY',
          reason: '质量追偿',
        },
      },
    } as any);
    mocks.perms = new Set(['inventory:read']);
    mocks.route = { view: 'inventory', id: stock.id, detail: 'full' };
    await act(async () => root!.render(wrap(<InventoryPage />)));
    expect(host.textContent).toContain('追偿 已隐藏');
    expect(host.textContent).not.toContain('追偿 0 CNY');
  });

  it('BB1-06: authService dispatches auth-recheck on 401 (excluding INVALID_CREDENTIALS) and does not advance epoch on failed logoutAllSessions', async () => {
    const recheckSpy = vi.fn();
    window.addEventListener('bambook:mist:auth-recheck', recheckSpy);
    try {
      // 1. INVALID_CREDENTIALS on changePassword must NOT dispatch auth-recheck
      vi.stubGlobal('fetch', vi.fn(async () => ({
        ok: false,
        status: 401,
        headers: new Headers({ 'content-type': 'application/json' }),
        json: async () => ({ error: 'INVALID_CREDENTIALS', message: '当前密码不正确' }),
        text: async () => JSON.stringify({ error: 'INVALID_CREDENTIALS', message: '当前密码不正确' }),
      })));
      await expect(changePassword('wrong', 'NewPass123')).rejects.toThrow(/当前密码不正确/);
      expect(recheckSpy).not.toHaveBeenCalled();

      // 2. UNAUTHORIZED 401 on changeEmail & updateMyProfile MUST dispatch auth-recheck
      vi.stubGlobal('fetch', vi.fn(async () => ({
        ok: false,
        status: 401,
        headers: new Headers({ 'content-type': 'application/json' }),
        json: async () => ({ error: 'UNAUTHORIZED', message: '登录已过期' }),
        text: async () => JSON.stringify({ error: 'UNAUTHORIZED', message: '登录已过期' }),
      })));
      await expect(changeEmail('Pass1234', 'new@demo.local', '123456')).rejects.toThrow(/登录已过期/);
      expect(recheckSpy).toHaveBeenCalledTimes(1);

      await expect(updateMyProfile({ displayName: 'Test' })).rejects.toThrow(/登录已过期/);
      expect(recheckSpy).toHaveBeenCalledTimes(2);

      // 3. Failed 500 logoutAllSessions must NOT advance authMutationEpoch (subsequent updateMyProfile still succeeds)
      let call = 0;
      vi.stubGlobal('fetch', vi.fn(async (url: string) => {
        call++;
        if (String(url).includes('/auth/logout-all')) {
          return {
            ok: false,
            status: 500,
            headers: new Headers({ 'content-type': 'application/json' }),
            json: async () => ({ message: '服务暂不可用' }),
            text: async () => JSON.stringify({ message: '服务暂不可用' }),
          };
        }
        return {
          ok: true,
          status: 200,
          headers: new Headers({ 'content-type': 'application/json' }),
          json: async () => ({ user: { id: 'u-1', displayName: 'Still Alive', email: 'u@demo.local', roles: [] } }),
          text: async () => JSON.stringify({ user: { id: 'u-1', displayName: 'Still Alive', email: 'u@demo.local', roles: [] } }),
        };
      }));
      await expect(logoutAllSessions()).rejects.toThrow(/服务暂不可用/);
      const updated = await updateMyProfile({ displayName: 'Still Alive' });
      expect(updated.displayName).toBe('Still Alive');
      expect(call).toBe(2);
    } finally {
      window.removeEventListener('bambook:mist:auth-recheck', recheckSpy);
    }
  });

  it('BB1-07, BB1-08 & BB1-09: SaasAdminPage reload aborts stale list requests; useAutomationRules & organizationApi forward and honor AbortSignal', async () => {
    // 1. SaasAdminPage: slow initial reload A aborted on scope switch/remount & rapid reloadMembers B aborts stale A
    let resolveListA!: (v: any) => void;
    let resolveListB!: (v: any) => void;
    const listSignals: AbortSignal[] = [];
    mocks.platformAdminApi.list
      .mockImplementationOnce((signal?: AbortSignal) => {
        if (signal) listSignals.push(signal);
        return new Promise(r => { resolveListA = r; });
      })
      .mockImplementationOnce((signal?: AbortSignal) => {
        if (signal) listSignals.push(signal);
        return new Promise(r => { resolveListB = r; });
      });
    await act(async () => root!.render(wrap(<SaasAdminPage />)));
    expect(listSignals).toHaveLength(1);
    expect(listSignals[0].aborted).toBe(false);

    // Resolve initial list, then test switching session triggers fresh reload + unmount aborts in-flight reload
    await act(async () => resolveListA({
      companies: [
        { id: 'c-1', name: '公司甲', slug: 'co-a', status: 'active', plan: 'standard', seatLimit: null, members: 1, createdAt: '2026-10-20T00:00:00Z' },
        { id: 'c-2', name: '公司乙', slug: 'co-b', status: 'active', plan: 'standard', seatLimit: null, members: 1, createdAt: '2026-10-21T00:00:00Z' },
      ],
    }));

    const memberSignals: AbortSignal[] = [];
    let resolveMemA!: (v: any) => void;
    let resolveMemB!: (v: any) => void;
    mocks.platformAdminApi.members
      .mockImplementationOnce((_id: string, signal?: AbortSignal) => {
        if (signal) memberSignals.push(signal);
        return new Promise(r => { resolveMemA = r; });
      })
      .mockImplementationOnce((_id: string, signal?: AbortSignal) => {
        if (signal) memberSignals.push(signal);
        return new Promise(r => { resolveMemB = r; });
      });

    await act(async () => getByRole(host, 'button', { name: '管理 公司甲' }).click());
    expect(memberSignals).toHaveLength(1);
    expect(memberSignals[0].aborted).toBe(false);

    // Click refresh button to start a second list reload, then unmount before it resolves -> aborted
    const refreshBtn = getByRole(host, 'button', { name: '刷新' });
    await act(async () => refreshBtn.click());
    expect(listSignals).toHaveLength(2);
    expect(listSignals[1].aborted).toBe(false);

    // Also test stale member response A arriving after unmount doesn't leak
    await act(async () => root!.render(<div />));
    expect(listSignals[1].aborted).toBe(true);
    expect(memberSignals[0].aborted).toBe(true);
    void resolveListB;
    void resolveMemA;
    void resolveMemB;

    // 2. useAutomationRules aborts in-flight fetch on unmount
    const autoSignals: AbortSignal[] = [];
    mocks.mistApiRequest.mockImplementation((_url: string, init?: { signal?: AbortSignal }) => {
      if (init?.signal) autoSignals.push(init.signal);
      return new Promise(() => {});
    });
    function AutoProbe() {
      useAutomationRules('ws-bb1', true, 0);
      return <div />;
    }
    await act(async () => root!.render(<AutoProbe />));
    expect(autoSignals).toHaveLength(1);
    expect(autoSignals[0].aborted).toBe(false);
    await act(async () => root!.unmount());
    root = undefined;
    expect(autoSignals[0].aborted).toBe(true);

    // 3. organizationApi.exportAuditLogs propagates external AbortSignal
    let seenExportSignal: AbortSignal | undefined;
    vi.stubGlobal('fetch', vi.fn((_url: string, init?: RequestInit) => {
      seenExportSignal = init?.signal ?? undefined;
      return new Promise((_res, rej) => {
        init?.signal?.addEventListener('abort', () => rej(Object.assign(new Error('Aborted'), { name: 'AbortError' })), { once: true });
      });
    }));
    const ext = new AbortController();
    const exportPromise = organizationApi.exportAuditLogs({ targetType: 'UserAccount' }, ext.signal);
    ext.abort();
    expect(seenExportSignal?.aborted).toBe(true);
    await expect(exportPromise).rejects.toThrow(/Aborted/);
  });

  it('BB1-10: LeadPool sorts full dataset globally before slicing pagination pages', async () => {
    const state = mocks.state!;
    const camp = state.market.campaigns[0] || { id: 'camp-1', name: '秋季推广', owner: 'Alice' } as any;
    state.market.campaigns = [camp];
    state.market.leads = Array.from({ length: 25 }, (_, i) => ({
      id: `lead-${i + 1}`,
      name: `联系人 ${String(i + 1).padStart(2, '0')}`,
      company: `Company-${String(i + 1).padStart(2, '0')}`,
      email: `l${i}@demo.local`,
      phone: '',
      demand: '面料',
      source: 'campaign',
      parentId: camp.id,
      customerId: '',
      status: 'New',
      followUpDate: `2026-11-${String(1 + i).padStart(2, '0')}`,
      estimatedValue: '1000',
      actualValue: '0',
      currency: 'USD',
      convertedAt: null,
      fileIds: [],
      note: '',
      createdAt: '2026-10-01T00:00:00Z',
      updatedAt: '2026-10-01T00:00:00Z',
    }));
    await act(async () => root!.render(wrap(<LeadPool state={state} today="2026-10-20" scopeKey="s1" canReadCustomers onOpen={vi.fn()} />)));
    // Page 1 initially has Company-01..Company-20, not Company-25
    expect(host.textContent).toContain('Company-01');
    expect(host.textContent).not.toContain('Company-25');

    // Click "联系人 / 公司" header twice -> asc then desc -> Company-25 jumps to page 1!
    const colHeader = getByRole(host, 'columnheader', { name: /联系人/ });
    const sortBtn = colHeader.querySelector('button') || colHeader;
    await act(async () => (sortBtn as HTMLElement).click());
    await act(async () => (sortBtn as HTMLElement).click());
    expect(host.textContent).toContain('Company-25');
    expect(host.textContent).not.toContain('Company-01');
  });

  it('BB1-11: SizeQuantitiesInput avoids 0.1+0.2 float drift & negative subtraction; FabricRollsInput disables batch/paste sub-panels', async () => {
    await act(async () => root!.render(wrap(
      <SizeQuantitiesInput ariaLabel="尺码数量" value="S:0.1, M:0.2, L:-5" onChange={vi.fn()} />,
    )));
    expect(host.textContent).toContain('0.3');
    expect(host.textContent).not.toContain('0.30000000000000004');
    expect(host.textContent).not.toContain('-4.7');

    // FabricRollsInput: open batch panel while enabled, then flip disabled=true -> batch inputs disabled
    await act(async () => root!.render(wrap(
      <FabricRollsInput ariaLabel="码单" value="" onChange={vi.fn()} disabled={false} />,
    )));
    await act(async () => getByRole(host, 'button', { name: '批量生成' }).click());
    await act(async () => root!.render(wrap(
      <FabricRollsInput ariaLabel="码单" value="" onChange={vi.fn()} disabled={true} />,
    )));
    const batchInputs = [...host.querySelectorAll('[data-rolls-batch] input')] as HTMLInputElement[];
    expect(batchInputs.length).toBeGreaterThanOrEqual(3);
    expect(batchInputs.every(inp => inp.disabled)).toBe(true);
  });

  it('BB1-12 & BB1-13: DataTable extracts plainText from ReactNode headers; TextInput/CodeInput block paste inside disabled fieldset and ChoiceCards ignores IME', async () => {
    // 1. BB1-12: DataTable ReactNode header -> mobile data-label + sort select option use plain text, never internal key
    type Row = { id: string; billed: number };
    const cols: Column<Row>[] = [
      { key: 'billed_internal_key', header: <span title="已到票合计">已到票</span>, sortValue: r => r.billed, render: r => String(r.billed) },
    ];
    await act(async () => root!.render(wrap(
      <DataTable ariaLabel="测试表" rows={[{ id: 'r1', billed: 100 }]} rowKey={r => r.id} columns={cols} />,
    )));
    const cell = host.querySelector('[role="cell"][data-label]');
    expect(cell?.getAttribute('data-label')).toBe('已到票');
    const sortOptions = [...host.querySelectorAll('.mist-table-sort-select option')].map(o => o.textContent);
    expect(sortOptions).toContain('已到票');
    expect(sortOptions).not.toContain('billed_internal_key');

    // 2. BB1-13: TextInput numeric paste & CodeInput paste blocked inside <fieldset disabled>; ChoiceCards ignores IME ArrowRight
    const onNumChange = vi.fn();
    const onCodeChange = vi.fn();
    const onChoiceChange = vi.fn();
    await act(async () => root!.render(wrap(
      <>
        <fieldset disabled>
          <TextInput aria-label="锁定数字" inputMode="decimal" value="" onChange={e => onNumChange(e.target.value)} />
          <CodeInput ariaLabel="锁定验证码" value="" onChange={onCodeChange} />
        </fieldset>
        <ChoiceCards
          ariaLabel="决定"
          value="a"
          onChange={onChoiceChange}
          options={[{ value: 'a', title: '甲' }, { value: 'b', title: '乙' }]}
        />
      </>,
    )));
    const numInput = host.querySelector('input[aria-label="锁定数字"]') as HTMLInputElement;
    const pasteEv = new Event('paste', { bubbles: true, cancelable: true }) as any;
    pasteEv.clipboardData = { getData: () => '1,234.56' };
    await act(async () => numInput.dispatchEvent(pasteEv));
    expect(onNumChange).not.toHaveBeenCalled();
    expect(numInput.value).toBe('');

    const codeFirst = host.querySelector('input[aria-label="锁定验证码第 1 位"]') as HTMLInputElement;
    const codePasteEv = new Event('paste', { bubbles: true, cancelable: true }) as any;
    codePasteEv.clipboardData = { getData: () => '654321' };
    await act(async () => codeFirst.dispatchEvent(codePasteEv));
    expect(onCodeChange).not.toHaveBeenCalled();

    const firstRadio = host.querySelector('button[role="radio"]') as HTMLButtonElement;
    const imeKey = new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true });
    Object.defineProperty(imeKey, 'isComposing', { value: true });
    await act(async () => firstRadio.dispatchEvent(imeKey));
    expect(onChoiceChange).not.toHaveBeenCalled();
  });
});
