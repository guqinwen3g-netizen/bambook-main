// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MistRoot, ToastProvider } from '../../../../components/mist';
import { createMistState, type MistContext, type MistState } from '../../../../server/src/shared/mistWorkspace';
import { DEVS, FABRICS, ORDERS } from '../../../../server/src/shared/mistSeed';
import { ensureEnglishCatalogue, setInterfaceLanguage, uiText } from '../../../../services/interfaceLanguage';
import { Nav, type MistRoute } from '../nav';
import {
  AiGuideProvider,
  buildLocalPageGuideSteps,
  isArrivedNavStep,
  normalizeGuideView,
  resolveGuideSectionLabel,
  resolveGuideViewKey,
  scanVisibleGuideTargets,
  useAiGuide,
  type GuideTargetDescriptor,
} from '../runtime/aiGuide';

const bridge = vi.hoisted(() => ({
  workspace: null as any,
  permissions: null as Set<string> | null,
  roles: [] as string[],
}));

vi.mock('../runtime/workspace', () => ({ useMistWorkspace: () => bridge.workspace }));
vi.mock('../runtime/auth', () => {
  const useMistSession = () => ({
    sessionKey: 'w36-session',
    localMode: true,
    user: { id: 'u-1', displayName: '陈青岚' },
    hasPermission: (scope: string) => bridge.permissions === null || bridge.permissions.has(scope),
    hasRole: (...roles: string[]) => roles.some(r => bridge.roles.includes(r)),
    canAccessView: () => true,
  });
  return { useMistSession, useOptionalMistSession: useMistSession };
});

import { HomePage } from '../pages/HomePage';
import { CompanyProfileSection } from '../pages/CompanyProfileSection';
import { FxPeriodRatesCard, FxRevaluationCard, PeriodCloseCard } from '../pages/FinanceBankAccounts';
import { FinancePayables } from '../pages/FinancePayables';
import { DataCenterPage } from '../pages/modules/DataCenterPage';
import { DashboardPage } from '../pages/modules/DashboardPage';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const cleanups: Array<() => void> = [];

function setBox(el: HTMLElement, width = 120, height = 36, left = 40, top = 40) {
  el.getBoundingClientRect = () => ({
    x: left,
    y: top,
    left,
    top,
    width,
    height,
    right: left + width,
    bottom: top + height,
    toJSON: () => ({}),
  });
}

function boxAllGuideNodes(root: ParentNode) {
  let y = 40;
  for (const el of root.querySelectorAll<HTMLElement>('[data-ai-guide]')) {
    setBox(el, 140, 36, 40, y);
    y += 48;
  }
}

function mountNode(element: React.ReactNode) {
  const host = document.createElement('div');
  document.body.append(host);
  const root: Root = createRoot(host);
  act(() => root.render(element));
  cleanups.push(() => {
    act(() => root.unmount());
    host.remove();
  });
  return { host, root };
}

function makeEmptyState(): MistState {
  let n = 0;
  const ctx: MistContext = { id: () => `w36-${++n}`, actorName: '陈青岚', now: '2026-12-13T04:00:00.000Z' };
  return createMistState(ctx, 'empty');
}

function wrapProviders(route: MistRoute, children: React.ReactNode, go = vi.fn()) {
  return (
    <MistRoot>
      <ToastProvider>
        <Nav.Provider value={{ route, go, theme: 'light', toggleTheme: vi.fn(), openPalette: vi.fn(), openAI: vi.fn() }}>
          {children}
        </Nav.Provider>
      </ToastProvider>
    </MistRoot>
  );
}

beforeEach(() => {
  localStorage.clear();
  bridge.permissions = null;
  bridge.roles = ['owner'];
  const state = makeEmptyState();
  bridge.workspace = {
    state,
    workspace: { id: 'ws-w36', name: '雾织新公司', revision: 1, ownerId: 'u-1', access: { role: 'owner', canManageCompany: true, hidden: [] } },
    loading: false,
    saving: false,
    pending: null,
    pendingCreate: null,
    error: '',
    run: vi.fn(async () => ({ result: {} })),
    refresh: vi.fn(),
    recover: vi.fn(),
    dismissError: vi.fn(),
  };
});

afterEach(() => {
  vi.useRealTimers();
  cleanups.splice(0).reverse().forEach(fn => fn());
  document.body.replaceChildren();
  localStorage.clear();
  setInterfaceLanguage('zh-CN');
});

describe('W36 Track 1: Fine-grained view:section guide routing & continuity', () => {
  it('normalizes view:section / detail routes, maps legacy aliases, and recognizes arrived nav.* steps across sections', () => {
    expect(resolveGuideViewKey({ view: 'company-settings', section: 'profile' })).toBe('company-settings:profile');
    expect(resolveGuideViewKey({ view: 'settings', section: 'company' })).toBe('company-settings:profile');
    expect(resolveGuideViewKey({ view: 'company-settings', section: 'seals' })).toBe('company-settings:seals');
    expect(resolveGuideViewKey({ view: 'payment-vouchers', section: 'accounts' })).toBe('payment-vouchers:accounts');
    expect(resolveGuideViewKey({ view: 'payment-vouchers', section: 'payables' })).toBe('payment-vouchers:payables');
    expect(resolveGuideViewKey({ view: 'payment-vouchers', section: 'payables:sources' })).toBe('payment-vouchers:payables');
    expect(resolveGuideViewKey({ view: 'payment-vouchers', section: 'receivables' })).toBe('payment-vouchers');
    expect(resolveGuideViewKey({ view: 'shipments', section: 'plans' })).toBe('shipments:plans');
    expect(resolveGuideViewKey({ view: 'shipments', section: 'execution' })).toBe('shipments:execution');
    expect(resolveGuideViewKey({ view: 'shipments', id: 'shp-1' })).toBe('shipments:detail');
    expect(resolveGuideViewKey({ view: 'data-center', section: 'import' })).toBe('data-center:import');
    expect(resolveGuideViewKey({ view: 'dashboard', section: 'team' })).toBe('dashboard:team');
    expect(resolveGuideViewKey({ view: 'dashboard', section: 'team-weekly' })).toBe('dashboard:team');
    // Assistant / search / calendar keep clean base keys without polluting section or breaking assistant termination
    expect(resolveGuideViewKey({ view: 'assistant', section: 'drawer' })).toBe('assistant');
    expect(resolveGuideViewKey({ view: 'search', section: '羊毛大衣' })).toBe('search');
    expect(resolveGuideViewKey({ view: 'calendar', section: '2026-12-13' })).toBe('calendar');
    expect(resolveGuideViewKey({ view: 'orders/detail', id: 'ord-1' })).toBe('orders/detail');
    expect(resolveGuideViewKey({ view: 'development/new', id: 'draft-1' })).toBe('development/new');

    expect(normalizeGuideView('settings:profile')).toBe('company-settings:profile');
    expect(normalizeGuideView('settings:seals')).toBe('company-settings:seals');
    // Align with routeAccess.personalSettingsSection: legacy personal setting links route to AccountPage
    for (const legacyView of ['settings', 'system-settings', 'company-settings', 'workspace-settings']) {
      expect(normalizeGuideView(`${legacyView}:account`)).toBe('account:profile');
      expect(normalizeGuideView(`${legacyView}:appearance`)).toBe('account:appearance');
      expect(normalizeGuideView(`${legacyView}:security`)).toBe('account:security');
      expect(resolveGuideViewKey({ view: legacyView, section: 'account' })).toBe('account:profile');
      expect(resolveGuideViewKey({ view: legacyView, section: 'appearance' })).toBe('account:appearance');
      expect(resolveGuideViewKey({ view: legacyView, section: 'security' })).toBe('account:security');
    }
    const legacyAccountSteps = buildLocalPageGuideSteps('settings:appearance', [
      { key: 'account.section.appearance', label: '外观', kind: 'tab', active: true },
      { key: 'account.section.security', label: '安全', kind: 'tab' },
      { key: 'account.section.profile', label: '个人资料', kind: 'tab' },
    ]);
    expect(legacyAccountSteps.map(s => s.target)).toEqual(['account.section.security', 'account.section.profile']);
    expect(resolveGuideSectionLabel('company-settings:seals')).toBe('印章管理');
    expect(resolveGuideSectionLabel('payment-vouchers:accounts')).toBe('账户与余额');
    expect(resolveGuideSectionLabel('payment-vouchers:payables')).toBe('应付待办');
    expect(resolveGuideSectionLabel('orders/detail')).toBe('');

    expect(isArrivedNavStep({ target: 'nav.company-settings' }, 'company-settings:seals')).toBe(true);
    expect(isArrivedNavStep({ target: 'nav.shipments' }, 'shipments:plans')).toBe(true);
    expect(isArrivedNavStep({ target: 'nav.payment-vouchers' }, 'payment-vouchers:accounts')).toBe(true);
    expect(isArrivedNavStep({ target: 'nav.orders' }, 'payment-vouchers:accounts')).toBe(false);
  });

  it('continues rainbow AI guide seamlessly across same-view section switches (profile->seals, accounts->payables, plans->execution) even with async child state sync', async () => {
    vi.useFakeTimers();
    let api: ReturnType<typeof useAiGuide> | null = null;

    function MultiSectionHarness({ viewKey }: { viewKey: string }) {
      // Simulate pages like SettingsPage/FinancePage/ShipmentsPage that sync route.section in child useEffect
      const [renderedKey, setRenderedKey] = React.useState(viewKey);
      React.useEffect(() => {
        const t = window.setTimeout(() => setRenderedKey(viewKey), 20);
        return () => window.clearTimeout(t);
      }, [viewKey]);

      function Body() {
        api = useAiGuide();
        const containerRef = React.useRef<HTMLDivElement>(null);
        React.useLayoutEffect(() => {
          if (containerRef.current) boxAllGuideNodes(containerRef.current);
        }, [renderedKey]);

        return (
          <div ref={containerRef} className="mist-canvas">
            {renderedKey === 'company-settings:profile' && (
              <>
                <input data-ai-guide="company-profile.legal-name" aria-label="公司中文抬头" />
                <button type="button" data-ai-guide="company-profile.save">保存公司资料</button>
                <button type="button" role="tab" data-ai-guide="admin.section.seals">印章</button>
              </>
            )}
            {renderedKey === 'company-settings:seals' && (
              <>
                <button type="button" role="tab" aria-selected="true" data-ai-guide="admin.section.seals">印章</button>
                <button type="button" data-ai-guide="admin.seals-register">登记印章</button>
              </>
            )}
            {(renderedKey === 'payment-vouchers:accounts' || renderedKey === 'payment-vouchers:payables') && (
              <button type="button" data-ai-guide="finance.voucher-export">凭证导出</button>
            )}
            {renderedKey === 'payment-vouchers:accounts' && (
              <>
                <button type="button" data-ai-guide="finance.fx-period-rate">登记月末汇率</button>
                <button type="button" data-ai-guide="finance.period-close">期末结账</button>
              </>
            )}
            {renderedKey === 'payment-vouchers:payables' && (
              <>
                <button type="button" data-ai-guide="finance.payables.register-bill">登记供应商票据</button>
                <button type="button" data-ai-guide="finance.payables.request-payment">申请票据付款</button>
              </>
            )}
            {renderedKey === 'shipments:plans' && (
              <>
                <button type="button" role="tab" aria-selected="true" data-ai-guide="shipments.tab.plans">出运计划</button>
                <button type="button" role="tab" aria-selected="false" data-ai-guide="shipments.tab.list">出运执行</button>
                <button type="button" data-ai-guide="shipping-plans.create">新建出运计划</button>
              </>
            )}
            {renderedKey === 'shipments:execution' && (
              <>
                <button type="button" role="tab" aria-selected="false" data-ai-guide="shipments.tab.plans">出运计划</button>
                <button type="button" role="tab" aria-selected="true" data-ai-guide="shipments.tab.list">出运执行</button>
                <button type="button" data-ai-guide="shipments.create">新建出运</button>
              </>
            )}
          </div>
        );
      }

      return (
        <MistRoot>
          <AiGuideProvider scopeKey="ws-1:u-1" currentView={viewKey} pageLabel={resolveGuideSectionLabel(viewKey) || undefined}>
            <Body />
          </AiGuideProvider>
        </MistRoot>
      );
    }

    const { host, root } = mountNode(<MultiSectionHarness viewKey="company-settings:profile" />);

    // 1. Start guide on company-settings:profile
    act(() => {
      expect(api!.startLocalPageGuide('company-settings:profile')).toBe(true);
    });
    expect(api!.activeGuide?.steps[0].target).toBe('company-profile.legal-name');
    expect(host.querySelector<HTMLElement>('.mist-guide-spotlight')?.dataset.aiGuideSpotlight).toBe('company-profile.legal-name');

    // 2. Switch same-view section: company-settings:profile -> company-settings:seals
    act(() => root.render(<MultiSectionHarness viewKey="company-settings:seals" />));
    // Child DOM hasn't switched yet -> waits cleanly instead of re-latching old profile anchors
    act(() => { vi.advanceTimersByTime(30); });
    await act(async () => { await Promise.resolve(); });
    expect(api!.activeGuide?.steps[0].target).toBe('admin.seals-register');
    expect(host.querySelector<HTMLElement>('.mist-guide-spotlight')?.dataset.aiGuideSpotlight).toBe('admin.seals-register');
    expect(host.querySelector('.mist-guide-banner')?.textContent).toContain('已进入「印章管理」· 继续引导');

    // 3. Switch to payment-vouchers:accounts -> then payment-vouchers:payables (topbar voucher-export stays mounted!)
    act(() => root.render(<MultiSectionHarness viewKey="payment-vouchers:accounts" />));
    act(() => { vi.advanceTimersByTime(30); });
    await act(async () => { await Promise.resolve(); });
    expect(api!.activeGuide?.steps[0].target).toBe('finance.fx-period-rate');

    act(() => root.render(<MultiSectionHarness viewKey="payment-vouchers:payables" />));
    act(() => { vi.advanceTimersByTime(30); });
    await act(async () => { await Promise.resolve(); });
    expect(api!.activeGuide?.steps[0].target).toBe('finance.payables.register-bill');
    expect(api!.activeGuide?.steps.some(s => s.target === 'finance.voucher-export')).toBe(false);
    expect(host.querySelector('.mist-guide-banner')?.textContent).toContain('已进入「应付待办」· 继续引导');

    // 4. Switch to shipments:plans -> shipments:execution
    act(() => root.render(<MultiSectionHarness viewKey="shipments:plans" />));
    act(() => { vi.advanceTimersByTime(30); });
    await act(async () => { await Promise.resolve(); });
    expect(api!.activeGuide?.steps[0].target).toBe('shipping-plans.create');

    act(() => root.render(<MultiSectionHarness viewKey="shipments:execution" />));
    act(() => { vi.advanceTimersByTime(30); });
    await act(async () => { await Promise.resolve(); });
    expect(api!.activeGuide?.steps[0].target).toBe('shipments.create');
    expect(host.querySelector('.mist-guide-banner')?.textContent).toContain('已进入「出运执行」· 继续引导');
  });

  it('covers new high-frequency presets (development/new, data-center, dashboard, settings/finance sections) and falls back smoothly to base view', () => {
    const devNewSteps = buildLocalPageGuideSteps('development/new', [
      { key: 'dev-create.steps', label: '开发建档步骤', kind: 'section' },
      { key: 'dev-create.name', label: '开发对象名称', kind: 'input' },
      { key: 'dev-create.customer', label: '选择客户', kind: 'input' },
      { key: 'dev-create.next', label: '下一步', kind: 'button' },
      { key: 'dev-create.save-draft', label: '存为草稿', kind: 'button' },
    ]);
    expect(devNewSteps.map(s => s.target)).toEqual([
      'dev-create.name',
      'dev-create.customer',
      'dev-create.next',
      'dev-create.save-draft',
      'dev-create.steps',
    ]);

    // Unknown section smoothly falls back to base view preset
    const fallbackSettings = buildLocalPageGuideSteps('company-settings:custom-tab', [
      { key: 'admin.create-account', label: '新建账号', kind: 'button' },
      { key: 'admin.section.seals', label: '印章', kind: 'tab' },
    ]);
    expect(fallbackSettings.map(s => s.target)).toEqual(['admin.create-account', 'admin.section.seals']);

    // Skips disabled targets without disabledReason in BOTH presets and generic fallback, while preserving disabled targets WITH disabledReason
    const homeWithDeadBtn = buildLocalPageGuideSteps('home', [
      { key: 'home.new-dev', label: '新建开发案', kind: 'button', disabled: true },
      { key: 'home.new-todo', label: '新建待办', kind: 'button' },
      { key: 'home.approvals', label: '审批与放行', kind: 'button', disabled: true, disabledReason: '暂无待我审批单据' },
    ]);
    expect(homeWithDeadBtn.map(s => s.target)).toEqual(['home.approvals', 'home.new-todo']);
    expect(homeWithDeadBtn[0].tip).toBe('暂无待我审批单据');

    const genericWithDeadBtn = buildLocalPageGuideSteps('unknown-page', [
      { key: 'unknown.dead', label: '死按钮', kind: 'button', disabled: true },
      { key: 'unknown.live', label: '主按钮', kind: 'button' },
      { key: 'unknown.explained', label: '受限操作', kind: 'button', disabled: true, disabledReason: '请先完善资料' },
    ]);
    expect(genericWithDeadBtn.map(s => s.target)).toEqual(['unknown.live', 'unknown.explained']);
  });
});

describe('W36 Track 1: Day-1 onboarding anchors & HomePage permission gating', () => {
  it('CompanyProfileSection exposes form input & save anchors ahead of admin.section.seals', () => {
    const { host } = mountNode(
      wrapProviders(
        { view: 'company-settings', section: 'profile' },
        <div className="mist-canvas">
          <button type="button" role="tab" data-ai-guide="admin.section.seals">印章</button>
          <CompanyProfileSection member={false} active />
        </div>,
      ),
    );
    boxAllGuideNodes(host);
    const targets = scanVisibleGuideTargets(host);
    const steps = buildLocalPageGuideSteps('company-settings:profile', targets);

    expect(steps.map(s => s.target)).toEqual([
      'company-profile.legal-name',
      'company-profile.english-name',
      'company-profile.bank',
      'company-profile.save',
      'admin.section.seals',
    ]);
    expect(steps[0].target).not.toBe('admin.section.seals');
  });

  it('FinanceBankAccounts and FinancePayables expose main-content anchors ahead of topbar voucher-export', () => {
    // 1. Accounts view (Day-1 empty tenant)
    const accountsMount = mountNode(
      wrapProviders(
        { view: 'payment-vouchers', section: 'accounts' },
        <div className="mist-canvas">
          <button type="button" data-ai-guide="finance.voucher-export">凭证导出</button>
          <FxPeriodRatesCard />
          <FxRevaluationCard />
          <PeriodCloseCard />
        </div>,
      ),
    );
    boxAllGuideNodes(accountsMount.host);
    const accountTargets = scanVisibleGuideTargets(accountsMount.host);
    const accountSteps = buildLocalPageGuideSteps('payment-vouchers:accounts', accountTargets);
    expect(accountSteps[0]?.target).toBe('finance.fx-period-rate');
    expect(accountSteps.some(s => s.target === 'finance.period-close')).toBe(true);
    expect(accountSteps.findIndex(s => s.target === 'finance.fx-period-rate')).toBeLessThan(
      accountSteps.findIndex(s => s.target === 'finance.voucher-export'),
    );

    // 2. Payables view (Day-1 empty tenant)
    const payablesMount = mountNode(
      wrapProviders(
        { view: 'payment-vouchers', section: 'payables' },
        <div className="mist-canvas">
          <button type="button" data-ai-guide="finance.voucher-export">凭证导出</button>
          <FinancePayables />
        </div>,
      ),
    );
    boxAllGuideNodes(payablesMount.host);
    const payableTargets = scanVisibleGuideTargets(payablesMount.host);
    const payableSteps = buildLocalPageGuideSteps('payment-vouchers:payables', payableTargets);
    expect(payableSteps[0]?.target).toBe('finance.payables.register-bill');
    expect(payableSteps.some(s => s.target === 'finance.payables.import-opening')).toBe(true);
    expect(payableSteps.some(s => s.target === 'finance.payables.request-payment')).toBe(true);
    expect(payableSteps.some(s => s.target === 'finance.voucher-export')).toBe(false);
  });

  it('DataCenterPage sinks data-ai-guide off <Card> onto real actionable buttons and <Switch>', () => {
    const { host } = mountNode(wrapProviders({ view: 'data-center', section: 'import' }, <DataCenterPage />));
    boxAllGuideNodes(host);

    // Zero <Card> (.mist-card) carries data-ai-guide
    for (const card of host.querySelectorAll('.mist-card')) {
      expect(card.hasAttribute('data-ai-guide')).toBe(false);
    }

    const importAnchor = host.querySelector<HTMLElement>('[data-ai-guide="data-center.import"]');
    expect(importAnchor).not.toBeNull();
    expect(importAnchor!.classList.contains('mist-card')).toBe(false);
    expect(importAnchor!.querySelector('button')).not.toBeNull();

    const switchAnchor = host.querySelector<HTMLElement>('[data-ai-guide="data-center.no-opening"]');
    expect(switchAnchor).not.toBeNull();
    expect(switchAnchor!.classList.contains('mist-card')).toBe(false);
    expect(switchAnchor!.querySelector('input[role="switch"]')).not.toBeNull();

    const steps = buildLocalPageGuideSteps('data-center:import', scanVisibleGuideTargets(host));
    expect(steps[0]?.target).toBe('data-center.import.customer');
    expect(steps.some(s => s.target === 'data-center.no-opening')).toBe(true);
  });

  it('DashboardPage provides actionable guide anchors for both managers and regular members (zero-anchor slow request eliminated)', () => {
    // Manager with team tab
    const mgr = mountNode(wrapProviders({ view: 'dashboard' }, <DashboardPage />));
    boxAllGuideNodes(mgr.host);
    const mgrSteps = buildLocalPageGuideSteps('dashboard', scanVisibleGuideTargets(mgr.host));
    expect(mgrSteps.map(s => s.target)).toEqual([
      'dashboard.orders',
      'dashboard.overdue-orders',
      'dashboard.overdue-invoices',
      'dashboard.risks',
      'dashboard.aging-detail',
      'dashboard.tab.team',
    ]);

    // Non-manager member with orders:read only gets the 2 authorized order steps (no finance/risk leakage)
    bridge.permissions = new Set(['orders:read']);
    bridge.workspace = {
      ...bridge.workspace,
      workspace: { ...bridge.workspace.workspace, access: { role: 'member', canManageCompany: false, hidden: [] } },
    };
    const member = mountNode(wrapProviders({ view: 'dashboard' }, <DashboardPage />));
    boxAllGuideNodes(member.host);
    const memberSteps = buildLocalPageGuideSteps('dashboard', scanVisibleGuideTargets(member.host));
    expect(memberSteps.map(s => s.target)).toEqual([
      'dashboard.orders',
      'dashboard.overdue-orders',
    ]);

    // Non-manager member with orders/invoices/risk/reports read (still no team tab) gets all 5 instant local steps
    bridge.permissions = new Set(['orders:read', 'invoices:read', 'risk:read', 'reports:read']);
    const multiPermMember = mountNode(wrapProviders({ view: 'dashboard' }, <DashboardPage />));
    boxAllGuideNodes(multiPermMember.host);
    const multiPermSteps = buildLocalPageGuideSteps('dashboard', scanVisibleGuideTargets(multiPermMember.host));
    expect(multiPermSteps.map(s => s.target)).toEqual([
      'dashboard.orders',
      'dashboard.overdue-orders',
      'dashboard.overdue-invoices',
      'dashboard.risks',
      'dashboard.aging-detail',
    ]);
  });

  it('HomePage hides the dead 新建开发案 button for non-product-write roles (finance/QC/logistics) and shows it for product writers', () => {
    // Finance / QC / Logistics without products:write -> zero dead 新建开发案 button
    for (const rolePerms of [
      ['invoices:read', 'vouchers:write'],
      ['qc:read', 'qc:inspect'],
      ['shipments:read', 'logistics:handle'],
    ]) {
      bridge.permissions = new Set(rolePerms);
      const { host } = mountNode(wrapProviders({ view: 'cockpit' }, <HomePage />));
      const buttons = [...host.querySelectorAll('button')].map(b => b.textContent?.trim());
      expect(buttons).not.toContain('新建开发案');
      expect(host.querySelector('[data-ai-guide="home.new-dev"]')).toBeNull();
      expect(host.querySelector('[data-ai-guide="home.new-todo"]')).not.toBeNull();
    }

    // Sales / Product writer with products:write -> enabled 新建开发案 button
    bridge.permissions = new Set(['products:read', 'products:write']);
    const writer = mountNode(wrapProviders({ view: 'cockpit' }, <HomePage />));
    const newDevBtn = writer.host.querySelector<HTMLButtonElement>('[data-ai-guide="home.new-dev"]');
    expect(newDevBtn).not.toBeNull();
    expect(newDevBtn!.disabled).toBe(false);
    expect(newDevBtn!.textContent?.trim()).toBe('新建开发案');
  });
});

describe('W36 Track 1: W35-NEW-1a/1b 100.0/100.0 EN catalogue verification', () => {
  it('translates QC 待评审 concisely, translates 待新样复验 and all seed states with zero Chinese remnants', async () => {
    await ensureEnglishCatalogue();
    setInterfaceLanguage('en-US');

    expect(uiText('QC 待评审')).toBe('Pending QC review');
    expect(uiText('待新样复验')).toBe('Pending re-sample inspection');
    expect(uiText('结算')).toBe('Settlement');
    expect(uiText('待登记来源')).toBe('Unbilled sources');
    expect(uiText('修改既有出运单不能重新关联其他出运计划')).toBe('Cannot relink an existing shipment to a different shipping plan');

    // Verify rendered FinancePayables guide labels in en-US contain zero Chinese remnants
    const payablesEn = mountNode(wrapProviders({ view: 'payment-vouchers', section: 'payables' }, <FinancePayables />));
    const HAS_ZH = /[\u4e00-\u9fff]/;
    for (const el of payablesEn.host.querySelectorAll<HTMLElement>('[data-ai-guide-label]')) {
      const label = el.dataset.aiGuideLabel ?? '';
      expect(HAS_ZH.test(label), `Chinese leaked in data-ai-guide-label: ${label}`).toBe(false);
    }
    const allSeedStates = [
      ...DEVS.map(d => d.state),
      ...FABRICS.map(f => f.state),
      ...ORDERS.map(o => o.state),
    ];
    for (const stateLabel of allSeedStates) {
      const translated = uiText(stateLabel);
      expect(HAS_ZH.test(translated), `untranslated seed state "${stateLabel}" => "${translated}"`).toBe(false);
      expect(translated.length, `overlong status translation for "${stateLabel}": ${translated}`).toBeLessThan(40);
    }

    // All new Wave 36 AI guide presets also render in clean EN without Chinese remnants
    const presetsToCheck: Array<[string, GuideTargetDescriptor[]]> = [
      ['development/new', [{ key: 'dev-create.name', label: 'Name', kind: 'input' }, { key: 'dev-create.next', label: 'Next', kind: 'button' }]],
      ['company-settings:profile', [{ key: 'company-profile.legal-name', label: 'Legal Name', kind: 'input' }, { key: 'company-profile.save', label: 'Save', kind: 'button' }]],
      ['payment-vouchers:accounts', [{ key: 'finance.fx-period-rate', label: 'FX Rate', kind: 'button' }, { key: 'finance.period-close', label: 'Close', kind: 'button' }]],
      ['payment-vouchers:payables', [{ key: 'finance.payables.register-bill', label: 'Register Bill', kind: 'button' }, { key: 'finance.payables.search', label: 'Search', kind: 'input' }]],
      ['data-center:import', [{ key: 'data-center.import.customer', label: 'Import', kind: 'button' }, { key: 'data-center.no-opening', label: 'No Opening', kind: 'button' }]],
      ['dashboard', [{ key: 'dashboard.orders', label: 'Orders', kind: 'button' }, { key: 'dashboard.aging-detail', label: 'Aging', kind: 'button' }]],
    ];
    for (const [view, targets] of presetsToCheck) {
      const steps = buildLocalPageGuideSteps(view, targets);
      expect(steps.length).toBeGreaterThan(0);
      for (const step of steps) {
        expect(HAS_ZH.test(step.title), `${view} EN title: ${step.title}`).toBe(false);
        expect(HAS_ZH.test(step.tip), `${view} EN tip: ${step.tip}`).toBe(false);
      }
    }
  });
});
