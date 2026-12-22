// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ensureEnglishCatalogue, setInterfaceLanguage } from '../../../../services/interfaceLanguage';
import { Checkbox, ChoiceCards, Dropdown, Field, MistRoot, Slider } from '../../../../components/mist';
import { AiGuideOverlay, isStepViewMismatched } from '../../../../components/mist/AiGuideOverlay';
import { AutocompleteInput } from '../../../../components/mist/AutocompleteInput';
import { createGuideBlockDeltaFilter } from './assistantResponse';
import {
  AiGuideProvider,
  DEFAULT_AGENT_STEP_DELAY_MS,
  DEFAULT_CONTINUATION_SETTLE_MS,
  MAX_CONTINUATION_ROUNDS,
  MAX_FORM_GUIDE_TARGETS,
  MAX_GUIDE_STEPS,
  MAX_GUIDE_TARGETS,
  buildLocalPageGuideSteps,
  filterCurrentPageGuideSteps,
  filterCurrentPageGuideTargets,
  isArrivedNavStep,
  isDisallowedGuideTarget,
  normalizeGuideView,
  resolveGuideElement,
  resolveGuideSectionLabel,
  scanVisibleGuideTargets,
  useAiGuide,
  type AiGuideContinuationContext,
  type AiGuideStep,
  type GuideTargetDescriptor,
} from './aiGuide';
import { isValidAssistantGuideStep, parseAssistantGuideSteps } from './assistantResponse';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const cleanups: Array<() => void> = [];
function render(element: React.ReactNode) {
  const container = document.createElement('div');
  document.body.append(container);
  const root: Root = createRoot(container);
  act(() => root.render(element));
  cleanups.push(() => {
    act(() => root.unmount());
    container.remove();
  });
  return container;
}

function setBox(el: HTMLElement, width: number, height: number, left = 40, top = 40) {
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

afterEach(() => {
  vi.useRealTimers();
  cleanups.splice(0).reverse().forEach(fn => fn());
  document.body.replaceChildren();
  window.history.replaceState(null, '', '/');
});

describe('scanVisibleGuideTargets', () => {
  it('collects visible business targets, captures active state, reads disabled metadata, and hard-blocks manual/ask meta anchors', () => {
    const root = document.createElement('div');
    root.className = 'mist-root';
    document.body.append(root);

    const visibleBtn = document.createElement('button');
    visibleBtn.dataset.aiGuide = 'orders.create';
    visibleBtn.dataset.aiGuideLabel = '新建订单';
    visibleBtn.textContent = '新建';
    setBox(visibleBtn, 120, 38);

    const disabledBtn = document.createElement('button');
    disabledBtn.dataset.aiGuide = 'shipment-detail.depart';
    disabledBtn.disabled = true;
    disabledBtn.title = '请先完成报关放行';
    disabledBtn.textContent = '登记离港';
    setBox(disabledBtn, 100, 36);

    const activeTab = document.createElement('button');
    activeTab.setAttribute('role', 'tab');
    activeTab.setAttribute('aria-selected', 'true');
    activeTab.dataset.aiGuide = 'orders.tab.fabric';
    activeTab.textContent = '面料订单';
    setBox(activeTab, 90, 34);

    const inactiveTab = document.createElement('button');
    inactiveTab.setAttribute('role', 'tab');
    inactiveTab.dataset.aiGuide = 'orders.tab.garment';
    inactiveTab.textContent = '成衣订单';
    setBox(inactiveTab, 90, 34);

    // 套娃元入口：无论怎么挂在 DOM 上，扫描器必须 100% 屏蔽
    const metaManual = document.createElement('a');
    metaManual.dataset.aiGuide = 'topbar.manual';
    metaManual.textContent = '使用手册';
    setBox(metaManual, 80, 32);

    const metaHomeManual = document.createElement('a');
    metaHomeManual.dataset.aiGuide = 'home.manual';
    metaHomeManual.textContent = '按岗位上手';
    setBox(metaHomeManual, 80, 32);

    const metaEmptyManual = document.createElement('a');
    metaEmptyManual.dataset.aiGuide = 'home.empty-manual';
    metaEmptyManual.textContent = '按岗位上手';
    setBox(metaEmptyManual, 80, 32);

    const metaAsk = document.createElement('button');
    metaAsk.dataset.aiGuide = 'home.ask';
    metaAsk.textContent = '问小竹';
    setBox(metaAsk, 80, 32);

    const displayNone = document.createElement('button');
    displayNone.dataset.aiGuide = 'hidden.none';
    displayNone.style.display = 'none';
    displayNone.textContent = '不可见';
    setBox(displayNone, 100, 36);

    const hiddenAttrWrap = document.createElement('div');
    hiddenAttrWrap.hidden = true;
    const insideHidden = document.createElement('button');
    insideHidden.dataset.aiGuide = 'hidden.attr';
    insideHidden.textContent = '隐藏区按钮';
    setBox(insideHidden, 100, 36);
    hiddenAttrWrap.append(insideHidden);

    const zeroBox = document.createElement('button');
    zeroBox.dataset.aiGuide = 'hidden.zero';
    zeroBox.textContent = '零尺寸';
    setBox(zeroBox, 0, 0);

    const invalidKey = document.createElement('button');
    invalidKey.dataset.aiGuide = 'bad key with spaces';
    invalidKey.textContent = '非法键';
    setBox(invalidKey, 100, 36);

    const duplicate = document.createElement('button');
    duplicate.dataset.aiGuide = 'orders.create';
    duplicate.textContent = '重复键';
    setBox(duplicate, 100, 36);

    root.append(
      visibleBtn,
      disabledBtn,
      activeTab,
      inactiveTab,
      metaManual,
      metaHomeManual,
      metaEmptyManual,
      metaAsk,
      displayNone,
      hiddenAttrWrap,
      zeroBox,
      invalidKey,
      duplicate,
    );

    const targets = scanVisibleGuideTargets(root);
    expect(targets).toEqual([
      { key: 'orders.create', label: '新建订单', kind: 'button' },
      { key: 'shipment-detail.depart', label: '登记离港', kind: 'button', disabled: true, disabledReason: '请先完成报关放行' },
      { key: 'orders.tab.fabric', label: '面料订单', kind: 'tab', active: true },
      { key: 'orders.tab.garment', label: '成衣订单', kind: 'tab' },
    ]);
  });

  it('caps scanned targets at MAX_GUIDE_TARGETS (80)', () => {
    const root = document.createElement('div');
    root.className = 'mist-root';
    document.body.append(root);
    expect(MAX_GUIDE_TARGETS).toBe(80);
    for (let i = 0; i < 95; i++) {
      const btn = document.createElement('button');
      btn.dataset.aiGuide = `item.btn-${i}`;
      btn.textContent = `按钮 ${i}`;
      setBox(btn, 80, 32);
      root.append(btn);
    }
    const targets = scanVisibleGuideTargets(root);
    expect(targets).toHaveLength(MAX_GUIDE_TARGETS);
  });

  it('prioritizes .mist-canvas business anchors ahead of .mist-side nav.* when no modal is open, and strictly isolates blocking topModal targets (P1-1)', () => {
    const root = document.createElement('div');
    root.className = 'mist-root';
    document.body.append(root);

    // 侧栏在 DOM 中排在 .mist-canvas 之前
    const side = document.createElement('aside');
    side.className = 'mist-side';
    const navOrders = document.createElement('button');
    navOrders.dataset.aiGuide = 'nav.orders';
    navOrders.setAttribute('aria-current', 'page');
    navOrders.textContent = '订单管理';
    setBox(navOrders, 180, 38);

    const closedGroup = document.createElement('div');
    closedGroup.className = 'mist-nav-group';
    closedGroup.dataset.closed = 'true';
    const navCustoms = document.createElement('button');
    navCustoms.dataset.aiGuide = 'nav.customs';
    navCustoms.textContent = '外贸报关';
    setBox(navCustoms, 180, 38);
    closedGroup.append(navCustoms);

    const navAssistant = document.createElement('button');
    navAssistant.dataset.aiGuide = 'nav.assistant';
    navAssistant.textContent = '问小竹';
    setBox(navAssistant, 180, 38);

    const navManual = document.createElement('button');
    navManual.dataset.aiGuide = 'nav.manual';
    navManual.textContent = '使用手册';
    setBox(navManual, 180, 38);

    side.append(navOrders, closedGroup, navAssistant, navManual);

    const canvas = document.createElement('main');
    canvas.className = 'mist-canvas';
    const pageCreate = document.createElement('button');
    pageCreate.dataset.aiGuide = 'orders.create';
    pageCreate.textContent = '新建订单';
    setBox(pageCreate, 120, 38);
    canvas.append(pageCreate);

    root.append(side, canvas);

    // 无模态弹窗时：.mist-canvas 业务锚点排在 .mist-side nav.* 之前，且屏蔽元入口
    const pageTargets = scanVisibleGuideTargets(root);
    expect(pageTargets.map(t => t.key)).toEqual([
      'orders.create',
      'nav.orders',
      'nav.customs',
    ]);
    expect(pageTargets.find(t => t.key === 'nav.orders')?.active).toBe(true);
    expect(pageTargets.some(t => t.key === 'nav.assistant' || t.key === 'nav.manual')).toBe(false);

    // P1-1: 打开阻塞式模态弹窗后，严格隔离只扫 topModal，绝不泄露被遮挡的底层 canvas 或 sidebar nav.*
    const modal = document.createElement('div');
    modal.setAttribute('role', 'dialog');
    modal.setAttribute('aria-modal', 'true');
    const modalBtn = document.createElement('button');
    modalBtn.dataset.aiGuide = 'order-source.manual';
    modalBtn.textContent = '手工新建订单';
    setBox(modalBtn, 160, 44);
    modal.append(modalBtn);
    root.append(modal);

    const modalTargets = scanVisibleGuideTargets(root);
    expect(modalTargets.map(t => t.key)).toEqual(['order-source.manual']);
    expect(modalTargets[0]?.inModal).toBe(true);
  });
});

describe('buildLocalPageGuideSteps', () => {
  const sampleTargets = (keys: string[]): GuideTargetDescriptor[] =>
    keys.map(key => ({ key, label: key, kind: key.includes('.tab.') ? 'tab' : 'button' }));

  it('prioritizes core business actions over tabs, skips already-active tabs, and blocks all meta manual/ask targets', () => {
    expect(isDisallowedGuideTarget('home.manual')).toBe(true);
    expect(isDisallowedGuideTarget('home.empty-manual')).toBe(true);
    expect(isDisallowedGuideTarget('home.ask')).toBe(true);
    expect(isDisallowedGuideTarget('topbar.manual')).toBe(true);
    expect(isDisallowedGuideTarget('orders.create')).toBe(false);
    expect(isDisallowedGuideTarget('order-source.manual')).toBe(false);

    // 订单页已在「面料订单」Tab 时：优先业务主动作（建单/批量导入/检索），跳过已激活的 fabric Tab，不先傻傻高亮 garment Tab
    const ordersSteps = buildLocalPageGuideSteps('orders', [
      { key: 'orders.tab.garment', label: '成衣订单', kind: 'tab' },
      { key: 'orders.tab.fabric', label: '面料订单', kind: 'tab', active: true },
      { key: 'orders.create', label: '新建订单', kind: 'button' },
      { key: 'orders.bulk-import', label: '批量导入', kind: 'button' },
      { key: 'orders.search', label: '检索订单', kind: 'input' },
    ]);
    expect(ordersSteps.map(s => s.target)).toEqual([
      'orders.create',
      'orders.bulk-import',
      'orders.search',
      'orders.tab.garment',
    ]);
    expect(ordersSteps.every(s => s.title.length <= 14 && s.tip.length <= 36)).toBe(true);

    // 首页严禁套娃引导 home.ask / home.manual / topbar.manual
    const homeSteps = buildLocalPageGuideSteps('cockpit', sampleTargets([
      'home.focus',
      'home.approvals',
      'home.new-todo',
      'home.ask',
      'home.manual',
      'home.empty-manual',
      'topbar.manual',
    ]));
    expect(homeSteps.map(s => s.target)).toEqual(['home.focus', 'home.approvals', 'home.new-todo']);

    // 权限裁剪与禁用原因
    const pricingSteps = buildLocalPageGuideSteps('pricing', [
      { key: 'pricing.tab.fabric-cost', label: '面料工艺核价', kind: 'tab' },
      { key: 'pricing.save', label: '保存定价', kind: 'button', disabled: true, disabledReason: '请先完成必填试算项' },
    ]);
    expect(pricingSteps.map(s => s.target)).toEqual(['pricing.save', 'pricing.tab.fabric-cost']);
    expect(pricingSteps[0].tip).toBe('请先完成必填试算项');

    const orderCreateSteps = buildLocalPageGuideSteps('orders/new', sampleTargets(['order-create.steps', 'order-create.customer', 'order-create.next']));
    expect(orderCreateSteps.map(s => s.target)).toEqual(['order-create.customer', 'order-create.next', 'order-create.steps']);

    const orderDetailSteps = buildLocalPageGuideSteps('orders/detail', sampleTargets(['order-detail.approval', 'order-detail.procurement', 'order-detail.shipment']));
    expect(orderDetailSteps.map(s => s.target)).toEqual(['order-detail.approval', 'order-detail.procurement', 'order-detail.shipment']);

    const procurementSteps = buildLocalPageGuideSteps('procurement', sampleTargets(['procurement.tab.purchase', 'procurement.create']));
    expect(procurementSteps.map(s => s.target)).toEqual(['procurement.create', 'procurement.tab.purchase']);

    const productionSteps = buildLocalPageGuideSteps('production-board', sampleTargets(['production.board', 'production.release']));
    expect(productionSteps.map(s => s.target)).toEqual(['production.release', 'production.board']);

    const qcSteps = buildLocalPageGuideSteps('qc-workbench', sampleTargets(['qc.tab.pending', 'qc.claim', 'qc.submit-report']));
    expect(qcSteps.map(s => s.target)).toEqual(['qc.claim', 'qc.submit-report', 'qc.tab.pending']);

    // 出运详情抽屉打开时，单证与离港动作置顶，绝不被 MAX_GUIDE_STEPS=6 截断
    const shipmentsDetailSteps = buildLocalPageGuideSteps('shipments', [
      { key: 'shipments.tab.plans', label: '出运计划', kind: 'tab' },
      { key: 'shipments.tab.list', label: '正式出运', kind: 'tab', active: true },
      { key: 'shipping-plans.create', label: '新建计划', kind: 'button' },
      { key: 'shipments.create', label: '新建出运', kind: 'button' },
      { key: 'shipment-detail.ci', label: '签发 CI', kind: 'button' },
      { key: 'shipment-detail.pl', label: '签发 PL', kind: 'button' },
      { key: 'shipment-detail.customs', label: '报关草稿', kind: 'button' },
      { key: 'shipment-detail.depart', label: '登记离港', kind: 'button' },
    ]);
    expect(shipmentsDetailSteps.slice(0, 4).map(s => s.target)).toEqual([
      'shipment-detail.ci',
      'shipment-detail.pl',
      'shipment-detail.customs',
      'shipment-detail.depart',
    ]);

    const financeSteps = buildLocalPageGuideSteps('payment-vouchers', sampleTargets(['finance.register-receipt', 'finance.reconcile-confirm']));
    expect(financeSteps.map(s => s.target)).toEqual(['finance.register-receipt', 'finance.reconcile-confirm']);
  });

  it('falls back to generic steps for unknown pages while filtering disallowed meta targets', () => {
    const steps = buildLocalPageGuideSteps('custom-view', [
      { key: 'custom.manual', label: '帮助手册', kind: 'link' },
      { key: 'custom.ask', label: '问小竹', kind: 'button' },
      { key: 'nav.orders', label: '订单管理', kind: 'button' },
      { key: 'nav.customs', label: '外贸报关', kind: 'button' },
      { key: 'custom.export', label: '导出报表', kind: 'button' },
      { key: 'custom.filter', label: '按月筛选', kind: 'input' },
    ]);
    expect(steps.map(s => s.target)).toEqual(['custom.export', 'custom.filter']);
  });

  it('covers all 8 new module presets and view normalizations while strictly excluding nav.* from local page guides', () => {
    expect(normalizeGuideView('suppliers')).toBe('suppliers');
    expect(normalizeGuideView('inventory')).toBe('inventory');
    expect(normalizeGuideView('samples')).toBe('samples');
    expect(normalizeGuideView('emails')).toBe('emails');
    expect(normalizeGuideView('settings')).toBe('company-settings');
    expect(normalizeGuideView('company-settings')).toBe('company-settings');
    expect(normalizeGuideView('hr')).toBe('hr');
    expect(normalizeGuideView('bom')).toBe('bom');
    expect(normalizeGuideView('reports')).toBe('reports');

    const cases: Array<[string, string[], string[]]> = [
      ['approvals', ['nav.orders', 'approvals.tab.mine', 'approvals.tab.standby', 'approvals.agent-batch', 'approvals.signature', 'approvals.approve'], ['approvals.agent-batch', 'approvals.signature', 'approvals.approve', 'approvals.tab.mine', 'approvals.tab.standby']],
      ['quotations', ['nav.orders', 'quotations.search', 'quotations.create', 'quotations.submit-approval', 'quotations.convert', 'quotation-editor.next'], ['quotation-editor.next', 'quotations.create', 'quotations.submit-approval', 'quotations.convert', 'quotations.search']],
      ['crm', ['nav.orders', 'crm.tab.opportunities', 'crm.search', 'crm.create', 'crm.detail.new-quote'], ['crm.create', 'crm.detail.new-quote', 'crm.search', 'crm.tab.opportunities']],
      ['suppliers', ['nav.orders', 'suppliers.search', 'suppliers.rate', 'suppliers.rfq', 'suppliers.create'], ['suppliers.create', 'suppliers.rfq', 'suppliers.rate', 'suppliers.search']],
      ['customs', ['nav.orders', 'customs.tab.lc', 'customs.tab.rebate', 'customs.create', 'customs.items-generate', 'customs.rebate-file', 'customs.lc-create'], ['customs.create', 'customs.items-generate', 'customs.rebate-file', 'customs.lc-create', 'customs.tab.rebate', 'customs.tab.lc']],
      ['inventory', ['nav.orders', 'inventory.search', 'inventory.count', 'inventory.transfer', 'inventory.issue', 'inventory.receive-other'], ['inventory.receive-other', 'inventory.issue', 'inventory.transfer', 'inventory.count', 'inventory.search']],
      ['samples', ['nav.orders', 'samples.tab.requests', 'samples.search', 'samples.sync', 'samples.create'], ['samples.create', 'samples.sync', 'samples.search', 'samples.tab.requests']],
      ['emails', ['nav.orders', 'emails.search', 'emails.accounts', 'emails.sync', 'emails.compose'], ['emails.compose', 'emails.sync', 'emails.accounts', 'emails.search']],
      ['company-settings', ['nav.orders', 'admin.section.seals', 'admin.seals-register', 'admin.create-account'], ['admin.create-account', 'admin.seals-register', 'admin.section.seals']],
      ['hr', ['nav.orders', 'hr.tab.people', 'hr.create-team', 'hr.create-dept'], ['hr.create-dept', 'hr.create-team', 'hr.tab.people']],
    ];

    for (const [view, keys, expected] of cases) {
      const steps = buildLocalPageGuideSteps(view, sampleTargets(keys));
      expect(steps.map(s => s.target)).toEqual(expected);
      expect(steps.every(s => !s.target.startsWith('nav.'))).toBe(true);
      expect(steps.every(s => s.title.length <= 14 && s.tip.length <= 36)).toBe(true);
    }
  });
});

describe('AiGuideProvider cross-page continuity and scope isolation', () => {
  it('continues smoothly across route view changes (including lazy-loaded pages) and resets only when scopeKey changes', async () => {
    vi.useFakeTimers();
    let api: ReturnType<typeof useAiGuide> | null = null;

    function Page({ view, lazyReady }: { view: string; lazyReady: boolean }) {
      api = useAiGuide();
      const ordersBtnRef = React.useRef<HTMLButtonElement>(null);
      const createCustomerRef = React.useRef<HTMLButtonElement>(null);

      React.useLayoutEffect(() => {
        if (ordersBtnRef.current) setBox(ordersBtnRef.current, 120, 40, 100, 100);
        if (createCustomerRef.current) setBox(createCustomerRef.current, 160, 40, 140, 140);
      }, [view, lazyReady]);

      if (view === 'orders') {
        return React.createElement(
          'div',
          null,
          React.createElement(
            'button',
            { ref: ordersBtnRef, type: 'button', 'data-ai-guide': 'orders.create', 'data-ai-guide-label': '新建订单' },
            '新建订单',
          ),
        );
      }
      if (view === 'orders/new') {
        if (!lazyReady) return React.createElement('div', null, '加载中…');
        return React.createElement(
          'div',
          null,
          React.createElement(
            'button',
            { ref: createCustomerRef, type: 'button', 'data-ai-guide': 'order-create.customer', 'data-ai-guide-label': '选择客户' },
            '选择客户',
          ),
        );
      }
      return React.createElement('div', null, view);
    }

    function Harness({ scopeKey, view, pageLabel, lazyReady = true }: { scopeKey: string; view: string; pageLabel?: string; lazyReady?: boolean }) {
      return React.createElement(
        MistRoot,
        null,
        React.createElement(
          AiGuideProvider,
          { scopeKey, currentView: view, pageLabel },
          React.createElement(Page, { view, lazyReady }),
        ),
      );
    }

    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    cleanups.push(() => {
      act(() => root.unmount());
      container.remove();
    });

    // 1. 在订单列表页启动本地引导
    act(() => root.render(React.createElement(Harness, { scopeKey: 'ws-1:u-1', view: 'orders', pageLabel: '订单管理' })));
    let started = false;
    act(() => {
      started = api!.startLocalPageGuide('orders');
    });
    expect(started).toBe(true);
    expect(api!.activeGuide?.steps[0].target).toBe('orders.create');
    expect(container.querySelector<HTMLElement>('.mist-guide-spotlight')?.dataset.aiGuideSpotlight).toBe('orders.create');

    // 2. 切到 orders/new（模拟懒加载先展示骨架屏，且中途 pageLabel 异步更新）→ 引导绝不销毁，也不误杀 MutationObserver
    act(() => root.render(React.createElement(Harness, { scopeKey: 'ws-1:u-1', view: 'orders/new', pageLabel: '订单管理', lazyReady: false })));
    expect(api!.activeGuide).not.toBeNull();
    expect(container.querySelector('.mist-guide-spotlight')).toBeNull();

    // 懒加载中途 pageLabel 刷新为「新建订单」：不应中断 MutationObserver 监听
    act(() => root.render(React.createElement(Harness, { scopeKey: 'ws-1:u-1', view: 'orders/new', pageLabel: '新建订单', lazyReady: false })));

    // 3. 300ms 后新建订单页完成懒加载挂载锚点 → 经 rAF 节流后自动续接并亮起彩色光晕，浮卡显示最新「已进入「新建订单」· 继续引导」
    act(() => {
      vi.advanceTimersByTime(300);
      root.render(React.createElement(Harness, { scopeKey: 'ws-1:u-1', view: 'orders/new', pageLabel: '新建订单', lazyReady: true }));
    });
    await act(async () => {
      await Promise.resolve();
    });
    act(() => {
      vi.advanceTimersByTime(20);
    });
    await act(async () => {
      await Promise.resolve();
    });
    expect(api!.activeGuide?.steps[0].target).toBe('order-create.customer');
    expect(container.querySelector<HTMLElement>('.mist-guide-spotlight')?.dataset.aiGuideSpotlight).toBe('order-create.customer');
    expect(container.querySelector('.mist-guide-banner')?.textContent).toContain('已进入「新建订单」· 继续引导');

    // 3.5 切入无锚点页面并超过 2500ms settleTimer 后干净收束结束（绝不永久挂起或卡死侧栏）
    act(() => root.render(React.createElement(Harness, { scopeKey: 'ws-1:u-1', view: 'notifications', pageLabel: '通知中心', lazyReady: true })));
    act(() => {
      vi.advanceTimersByTime(2600);
    });
    expect(api!.activeGuide).toBeNull();
    expect(container.querySelector('.mist-guide-spotlight')).toBeNull();

    // 切回有锚点页后可重新正常启动引导
    act(() => root.render(React.createElement(Harness, { scopeKey: 'ws-1:u-1', view: 'orders', pageLabel: '订单管理', lazyReady: true })));
    act(() => {
      started = api!.startLocalPageGuide('orders');
    });
    expect(started).toBe(true);
    expect(api!.activeGuide?.steps[0].target).toBe('orders.create');
    expect(container.querySelector<HTMLElement>('.mist-guide-spotlight')?.dataset.aiGuideSpotlight).toBe('orders.create');

    // 4. 切换账号/公司 scopeKey → 彻底重置清零引导
    act(() => root.render(React.createElement(Harness, { scopeKey: 'ws-2:u-1', view: 'orders', pageLabel: '订单管理', lazyReady: true })));
    expect(api!.activeGuide).toBeNull();
    expect(container.querySelector('.mist-guide-spotlight')).toBeNull();
  });

  it('auto-advances to matching step.view in explicit multi-page workflows and blocks meta steps in startGuide', async () => {
    let api: ReturnType<typeof useAiGuide> | null = null;

    function Page({ view }: { view: string }) {
      api = useAiGuide();
      const refA = React.useRef<HTMLButtonElement>(null);
      const refB = React.useRef<HTMLButtonElement>(null);
      React.useLayoutEffect(() => {
        if (refA.current) setBox(refA.current, 110, 38, 60, 60);
        if (refB.current) setBox(refB.current, 140, 38, 90, 90);
      }, [view]);
      return view === 'orders'
        ? React.createElement('button', { ref: refA, type: 'button', 'data-ai-guide': 'orders.create' }, '新建订单')
        : React.createElement('button', { ref: refB, type: 'button', 'data-ai-guide': 'order-create.customer' }, '选择客户');
    }

    function Harness({ view }: { view: string }) {
      return React.createElement(
        MistRoot,
        null,
        React.createElement(
          AiGuideProvider,
          { scopeKey: 'ws-1:u-1', currentView: view },
          React.createElement(Page, { view }),
        ),
      );
    }

    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    cleanups.push(() => {
      act(() => root.unmount());
      container.remove();
    });

    act(() => root.render(React.createElement(Harness, { view: 'orders' })));

    // 套娃元步骤直接被 startGuide 拦截拒绝
    let metaStarted = true;
    act(() => {
      metaStarted = api!.startGuide([
        { target: 'home.manual', title: '查手册', tip: '不应启动' },
        { target: 'home.ask', title: '问小竹', tip: '不应启动' },
      ]);
    });
    expect(metaStarted).toBe(false);
    expect(api!.activeGuide).toBeNull();

    // 显式跨页工作流：orders -> orders/new
    act(() => {
      api!.startGuide([
        { target: 'orders.create', title: '点新建订单', tip: '打开建单流程', view: 'orders' },
        { target: 'order-create.customer', title: '选定签约客户', tip: '带出默认结算条件', view: 'orders/new' },
      ]);
    });
    expect(container.querySelector<HTMLElement>('.mist-guide-spotlight')?.dataset.aiGuideSpotlight).toBe('orders.create');

    act(() => root.render(React.createElement(Harness, { view: 'orders/new' })));
    await act(async () => {
      await Promise.resolve();
    });
    expect(api!.activeGuide?.activeIndex).toBe(1);
    expect(container.querySelector<HTMLElement>('.mist-guide-spotlight')?.dataset.aiGuideSpotlight).toBe('order-create.customer');
    expect(container.querySelector('.mist-guide-banner')?.textContent).toContain('已进入「新建订单」· 继续引导');
  });

  it('continues smoothly into target module business steps after clicking a sidebar nav.* step', async () => {
    vi.useFakeTimers();
    let api: ReturnType<typeof useAiGuide> | null = null;

    function Harness() {
      const [view, setView] = React.useState('cockpit');
      const [lazyReady, setLazyReady] = React.useState(false);
      const navRef = React.useRef<HTMLButtonElement>(null);
      const customsRef = React.useRef<HTMLButtonElement>(null);

      function Inner() {
        api = useAiGuide();
        React.useLayoutEffect(() => {
          if (navRef.current) setBox(navRef.current, 180, 38, 12, 160);
          if (customsRef.current) setBox(customsRef.current, 140, 38, 260, 120);
        }, [view, lazyReady]);
        return React.createElement(
          'div',
          { className: 'mist-app' },
          React.createElement(
            'aside',
            { className: 'mist-side' },
            React.createElement(
              'button',
              {
                ref: navRef,
                type: 'button',
                'data-ai-guide': 'nav.customs',
                'data-ai-guide-label': '外贸报关',
                onClick: () => {
                  setView('customs');
                  window.setTimeout(() => setLazyReady(true), 300);
                },
              },
              '外贸报关',
            ),
          ),
          React.createElement(
            'main',
            { className: 'mist-canvas' },
            view === 'customs' && lazyReady
              ? React.createElement(
                  'button',
                  { ref: customsRef, type: 'button', 'data-ai-guide': 'customs.create', 'data-ai-guide-label': '新建报关草稿' },
                  '新建报关草稿',
                )
              : React.createElement('div', null, view === 'customs' ? '加载中…' : '我的工作'),
          ),
        );
      }

      return React.createElement(
        MistRoot,
        null,
        React.createElement(AiGuideProvider, { scopeKey: 'ws-1:u-1', currentView: view }, React.createElement(Inner)),
      );
    }

    const container = render(React.createElement(Harness));

    act(() => {
      api!.startGuide([{ target: 'nav.customs', title: '前往外贸报关', tip: '点击左侧菜单进入报关页。' }]);
    });
    expect(container.querySelector<HTMLElement>('.mist-guide-spotlight')?.dataset.aiGuideSpotlight).toBe('nav.customs');

    // 点击侧栏 nav.customs 切页，期间经过 220ms 仍不误关，300ms 目标页挂载后自动续接 customs.create
    const navBtn = container.querySelector<HTMLButtonElement>('[data-ai-guide="nav.customs"]')!;
    act(() => navBtn.click());
    act(() => {
      vi.advanceTimersByTime(320);
    });
    await act(async () => {
      await Promise.resolve();
    });
    act(() => {
      vi.advanceTimersByTime(20);
    });
    await act(async () => {
      await Promise.resolve();
    });
    expect(api!.activeGuide?.steps[0].target).toBe('customs.create');
    expect(container.querySelector<HTMLElement>('.mist-guide-spotlight')?.dataset.aiGuideSpotlight).toBe('customs.create');
    expect(container.querySelector('.mist-guide-banner')?.textContent).toContain('已进入「外贸报关」· 继续引导');
  });

  it('drops arrived nav.X immediately on route change and cleanly terminates on timeout without locking spotlight on sidebar', async () => {
    vi.useFakeTimers();
    let api: ReturnType<typeof useAiGuide> | null = null;

    function Harness() {
      const [view, setView] = React.useState('cockpit');
      const navRef = React.useRef<HTMLButtonElement>(null);

      function Inner() {
        api = useAiGuide();
        React.useLayoutEffect(() => {
          if (navRef.current) setBox(navRef.current, 180, 38, 12, 160);
        }, [view]);
        return React.createElement(
          'div',
          { className: 'mist-app' },
          React.createElement(
            'aside',
            { className: 'mist-side' },
            React.createElement(
              'button',
              {
                ref: navRef,
                type: 'button',
                'data-ai-guide': 'nav.development',
                'data-ai-guide-label': '开发管理',
                onClick: () => setView('development'),
              },
              '开发管理',
            ),
          ),
          React.createElement(
            'main',
            { className: 'mist-canvas' },
            React.createElement('div', null, view === 'development' ? '无锚点占位页' : '我的工作'),
          ),
        );
      }

      return React.createElement(
        MistRoot,
        null,
        React.createElement(AiGuideProvider, { scopeKey: 'ws-1:u-1', currentView: view }, React.createElement(Inner)),
      );
    }

    const container = render(React.createElement(Harness));

    act(() => {
      api!.startGuide([{ target: 'nav.development', title: '前往开发管理', tip: '点击左侧菜单进入开发管理。' }]);
    });
    expect(container.querySelector<HTMLElement>('.mist-guide-spotlight')?.dataset.aiGuideSpotlight).toBe('nav.development');

    // 点击侧栏切入 development，但目标页始终无主内容区锚点：
    // 1) 切页后立即剔除已抵达的 nav.development，绝不继续高亮左侧菜单；
    const navBtn = container.querySelector<HTMLButtonElement>('[data-ai-guide="nav.development"]')!;
    act(() => navBtn.click());
    expect(container.querySelector('.mist-guide-spotlight')).toBeNull();
    expect(api!.activeGuide?.steps.some(step => step.target === 'nav.development')).toBeFalsy();

    // 2) 超过 2500ms settleTimer 仍无业务锚点时干净收束结束，绝不永久锁死侧栏
    act(() => {
      vi.advanceTimersByTime(2600);
    });
    expect(api!.activeGuide).toBeNull();
    expect(container.querySelector('.mist-guide-spotlight')).toBeNull();
  });

  it('recognizes arrived nav.* steps, excludes nav.*/topbar.* for current-page guidance, prioritizes order-detail.approval-bar, and covers all 15 module presets', () => {
    expect(isArrivedNavStep({ target: 'nav.development', title: '开发', tip: '进入开发' }, 'development')).toBe(true);
    expect(isArrivedNavStep({ target: 'nav.development', title: '开发', tip: '进入开发' }, 'development/detail')).toBe(true);
    expect(isArrivedNavStep({ target: 'nav.documents', title: '单证', tip: '进入单证' }, 'document-center')).toBe(true);
    expect(isArrivedNavStep({ target: 'nav.tools', title: '工具', tip: '进入工具' }, 'business-tools')).toBe(true);
    expect(isArrivedNavStep({ target: 'nav.orders', title: '订单', tip: '进入订单' }, 'development')).toBe(false);

    // 当前页主内容区过滤不含 nav.* 与 topbar.*
    const mixedTargets: GuideTargetDescriptor[] = [
      { key: 'nav.orders', label: '销售订单', kind: 'button' },
      { key: 'topbar.search', label: '全局搜索', kind: 'button' },
      { key: 'orders.create', label: '新建订单', kind: 'button' },
    ];
    expect(filterCurrentPageGuideTargets(mixedTargets).map(t => t.key)).toEqual(['orders.create']);
    expect(
      filterCurrentPageGuideSteps([
        { target: 'nav.orders', title: '订单', tip: '进入订单' },
        { target: 'topbar.help', title: '帮助', tip: '查看帮助' },
        { target: 'orders.create', title: '新建订单', tip: '点此新建' },
      ]).map(s => s.target),
    ).toEqual(['orders.create']);

    // P2 #11: orders/detail 审批人视图优先命中原地审批栏 order-detail.approval-bar，业务员视图自动回退 order-detail.approval
    const approverDetailSteps = buildLocalPageGuideSteps('orders/detail', [
      { key: 'order-detail.approval', label: '提交审批', kind: 'button', disabled: true },
      { key: 'order-detail.approval-bar', label: '原地审批', kind: 'button' },
      { key: 'order-detail.next-actions', label: '下一步动作', kind: 'button' },
    ]);
    expect(approverDetailSteps[0]?.target).toBe('order-detail.approval-bar');
    expect(approverDetailSteps[1]?.target).toBe('order-detail.next-actions');

    const salesDetailSteps = buildLocalPageGuideSteps('orders/detail', [
      { key: 'order-detail.approval', label: '提交审批', kind: 'button' },
      { key: 'order-detail.next-actions', label: '下一步动作', kind: 'button' },
    ]);
    expect(salesDetailSteps[0]?.target).toBe('order-detail.approval');

    // 全部 15 个补齐模块的预设均产出有效、简洁且不含 nav.* 的业务引导步骤
    const fifteenModules: Array<[string, GuideTargetDescriptor[]]> = [
      ['development', [{ key: 'development.create', label: '新建开发', kind: 'button' }, { key: 'development.search', label: '搜索开发', kind: 'input' }]],
      ['development/detail', [{ key: 'dev-detail.quote', label: '发起报价', kind: 'button' }, { key: 'dev-detail.order', label: '转销售订单', kind: 'button' }]],
      ['products', [{ key: 'products.create', label: '新建产品', kind: 'button' }, { key: 'products.search', label: '搜索产品', kind: 'input' }]],
      ['invoices', [{ key: 'invoices.confirm', label: '确认发票', kind: 'button' }, { key: 'invoices.search', label: '搜索发票', kind: 'input' }]],
      ['bom', [{ key: 'bom.create', label: '新建核算', kind: 'button' }, { key: 'bom.search', label: '搜索', kind: 'input' }]],
      ['documents', [{ key: 'documents.register', label: '登记单证', kind: 'button' }, { key: 'documents.search', label: '搜索单证', kind: 'input' }]],
      ['risks', [{ key: 'risks.create', label: '登记风险', kind: 'button' }, { key: 'risks.tab.signals', label: '风险信号', kind: 'tab' }]],
      ['claims', [{ key: 'claims.create', label: '新建索赔', kind: 'button' }, { key: 'claims.search', label: '搜索索赔', kind: 'input' }]],
      ['reports', [{ key: 'reports.export-xlsx', label: '导出 Excel', kind: 'button' }, { key: 'reports.filter-currency', label: '币种', kind: 'input' }]],
      ['relations', [{ key: 'relations.create', label: '建立关系档案', kind: 'button' }, { key: 'relations.search', label: '搜索关系档案', kind: 'input' }]],
      ['seasons', [{ key: 'seasons.create', label: '新建季节', kind: 'button' }, { key: 'seasons.tab.shows', label: '展会与线索', kind: 'tab' }]],
      ['marketing', [{ key: 'marketing.create', label: '创建活动', kind: 'button' }, { key: 'marketing.search', label: '搜索活动', kind: 'input' }]],
      ['calendar', [{ key: 'calendar.create', label: '新建日程', kind: 'button' }, { key: 'calendar.today', label: '今天', kind: 'button' }]],
      ['tools', [{ key: 'tools.length-input', label: '长度换算', kind: 'input' }, { key: 'tools.shortcuts', label: '常用业务计算', kind: 'button' }]],
      ['account', [{ key: 'account.section.appearance', label: '外观', kind: 'tab' }, { key: 'account.section.connections', label: 'Agent 连接', kind: 'tab' }]],
    ];

    for (const [view, targets] of fifteenModules) {
      const steps = buildLocalPageGuideSteps(view, [
        { key: `nav.${view.split('/')[0]}`, label: '侧栏导航', kind: 'button' },
        ...targets,
      ]);
      expect(steps.length, `${view} should produce steps`).toBeGreaterThan(0);
      for (const step of steps) {
        expect(step.target.startsWith('nav.')).toBe(false);
        expect(step.title.length, `${view} title ${step.title}`).toBeLessThanOrEqual(14);
        expect(step.tip.length, `${view} tip ${step.tip}`).toBeLessThanOrEqual(36);
      }
    }
  });

  it('W32 W31-NEW-2: preserves full English guide titles/tips and truncates overlong Latin text at word boundaries', async () => {
    await ensureEnglishCatalogue();
    setInterfaceLanguage('en-US');
    try {
      const claimSteps = buildLocalPageGuideSteps('claims', [
        { key: 'claims.create', label: 'New', kind: 'button' },
      ]);
      expect(claimSteps[0]?.title).toBe('Register customer complaint case');
      expect(claimSteps[0]?.tip).toBe('Link the source order and invoice to log a claim with attachments.');

      const customLongSteps = buildLocalPageGuideSteps('custom-en-view', [
        {
          key: 'custom.action',
          label: 'Register customer complaint with comprehensive attachments and finance audit trail',
          kind: 'button',
          disabled: true,
          disabledReason: 'Please complete customs clearance verification and upload the stamped commercial invoice before marking departed for this international textile shipment.',
        },
      ]);
      expect(customLongSteps[0]?.title).toMatch(/…$/);
      expect(customLongSteps[0]?.title.length).toBeLessThanOrEqual(56);
      expect(customLongSteps[0]?.title).not.toContain('compla…');
      expect(customLongSteps[0]?.tip).toMatch(/…$/);
      expect(customLongSteps[0]?.tip.length).toBeLessThanOrEqual(120);
      expect(customLongSteps[0]?.tip).not.toContain('internat…');

      let capturedGuide: ReturnType<typeof useAiGuide> | null = null;
      function Harness() {
        capturedGuide = useAiGuide();
        return null;
      }
      render(
        React.createElement(
          MistRoot,
          null,
          React.createElement(AiGuideProvider, { renderOverlay: false }, React.createElement(Harness)),
        ),
      );

      act(() => {
        capturedGuide!.startGuide([
          {
            target: 'claims.create',
            title: 'Register customer complaint',
            tip: 'Link the source order and invoice to log a claim with attachments.',
          },
          {
            target: 'claims.search',
            title: 'Search customer complaints across all overseas textile orders and linked invoices',
            tip: 'Filter customer claims by case code, order reference, linked invoice number, customer organization, settlement disposition status, and uploaded inspection attachments.',
          },
        ]);
      });

      const activeSteps = capturedGuide!.activeGuide?.steps ?? [];
      expect(activeSteps[0]?.title).toBe('Register customer complaint');
      expect(activeSteps[0]?.tip).toBe('Link the source order and invoice to log a claim with attachments.');
      expect(activeSteps[1]?.title).toMatch(/…$/);
      expect(activeSteps[1]?.title.length).toBeLessThanOrEqual(56);
      expect(activeSteps[1]?.tip).toMatch(/…$/);
      expect(activeSteps[1]?.tip.length).toBeLessThanOrEqual(140);
    } finally {
      setInterfaceLanguage('zh-CN');
    }
  });
});

describe('W48 UI-Agent form semantic scanner & bidirectional resolver', () => {
  it('scans modal/canvas form controls with field: keys, caps options at 12, truncates currentValue at 40, never captures password value, and resolves both data-ai-guide and field:', () => {
    expect(MAX_GUIDE_STEPS).toBe(10);

    const root = document.createElement('div');
    root.className = 'mist-root';
    document.body.append(root);

    const canvas = document.createElement('main');
    canvas.className = 'mist-canvas';

    const anchoredBtn = document.createElement('button');
    anchoredBtn.dataset.aiGuide = 'orders.create';
    anchoredBtn.textContent = '新建订单';
    setBox(anchoredBtn, 120, 36);
    canvas.append(anchoredBtn);

    const modal = document.createElement('div');
    modal.setAttribute('role', 'dialog');
    modal.setAttribute('aria-modal', 'true');

    const poInput = document.createElement('input');
    poInput.name = 'poNumber';
    poInput.required = true;
    poInput.setAttribute('aria-label', '客户 PO 号');
    poInput.value = 'PO-2026-SUPER-LONG-REFERENCE-CODE-1234567890-ABCDEFG';
    setBox(poInput, 200, 36);

    const pwdInput = document.createElement('input');
    pwdInput.type = 'password';
    pwdInput.id = 'apiSecret';
    pwdInput.setAttribute('aria-label', '接口密钥');
    pwdInput.value = 'top-secret-password-999';
    setBox(pwdInput, 200, 36);

    const currencySelect = document.createElement('select');
    currencySelect.name = 'currency';
    currencySelect.setAttribute('aria-label', '币种');
    for (let i = 1; i <= 15; i++) {
      const opt = document.createElement('option');
      opt.value = `CUR${i}`;
      opt.textContent = `币种 ${i}`;
      currencySelect.append(opt);
    }
    currencySelect.value = 'CUR2';
    setBox(currencySelect, 160, 36);

    const remarkTextarea = document.createElement('textarea');
    remarkTextarea.setAttribute('placeholder', '交付备注');
    remarkTextarea.value = '分两批出运';
    setBox(remarkTextarea, 240, 64);

    const submitBtn = document.createElement('button');
    submitBtn.type = 'submit';
    submitBtn.textContent = '提交订单';
    setBox(submitBtn, 120, 36);

    modal.append(poInput, pwdInput, currencySelect, remarkTextarea, submitBtn);
    root.append(canvas, modal);

    const targets = scanVisibleGuideTargets(root);

    const poTarget = targets.find(t => t.key === 'field:ponumber');
    expect(poTarget).toBeDefined();
    expect(poTarget?.required).toBe(true);
    expect(poTarget?.inModal).toBe(true);
    expect(poTarget?.currentValue?.length).toBeLessThanOrEqual(40);
    expect(poTarget?.currentValue?.endsWith('…')).toBe(true);

    // 密码框严禁采集 currentValue
    const pwdTarget = targets.find(t => t.key === 'field:apisecret');
    expect(pwdTarget).toBeDefined();
    expect(pwdTarget?.currentValue).toBeUndefined();

    // select 下拉选项上限 12 条
    const curTarget = targets.find(t => t.key === 'field:currency');
    expect(curTarget?.options).toHaveLength(12);
    expect(curTarget?.currentValue).toBe('币种 2');

    // 无 name/id 的 textarea 稳定生成 slug key
    const remarkTarget = targets.find(t => t.key === 'field:交付备注');
    expect(remarkTarget).toBeDefined();
    expect(remarkTarget?.currentValue).toBe('分两批出运');

    // 双向定位：同时支持 [data-ai-guide] 与 field:（含精确 name、小写 slug、中文 slug）
    expect(resolveGuideElement('orders.create', root)).toBe(anchoredBtn);
    expect(resolveGuideElement('field:poNumber', root)).toBe(poInput);
    expect(resolveGuideElement('field:ponumber', root)).toBe(poInput);
    expect(resolveGuideElement('field:apiSecret', root)).toBe(pwdInput);
    expect(resolveGuideElement('field:交付备注', root)).toBe(remarkTextarea);
    expect(resolveGuideElement('field:提交订单', root)).toBe(submitBtn);
  });

  it('allows up to 10 steps in startGuide for multi-step UI-Agent workflows', () => {
    let api: ReturnType<typeof useAiGuide> | null = null;
    function Harness() {
      api = useAiGuide();
      return null;
    }
    render(
      React.createElement(
        MistRoot,
        null,
        React.createElement(AiGuideProvider, { renderOverlay: false }, React.createElement(Harness)),
      ),
    );

    const tenSteps = Array.from({ length: 12 }, (_, idx) => ({
      target: `field:step-${idx + 1}`,
      title: `步骤 ${idx + 1}`,
      tip: `填写第 ${idx + 1} 项`,
    }));

    act(() => {
      expect(api!.startGuide(tenSteps)).toBe(true);
    });
    expect(api!.activeGuide?.steps).toHaveLength(10);
  });

  it('collects data-ai-guide-options & data-ai-guide-value from button[role="combobox"], AutocompleteInput, Dropdown and derives clean Chinese field labels', () => {
    expect(DEFAULT_AGENT_STEP_DELAY_MS).toBe(480);

    function OrderWizardProbe() {
      const [status, setStatus] = React.useState('draft');
      return React.createElement(
        MistRoot,
        null,
        React.createElement(
          'main',
          { className: 'mist-canvas' },
          React.createElement(
            Field,
            { label: '客户', required: true, hint: '选定后自动带出默认币种' },
            React.createElement(
              'button',
              {
                type: 'button',
                role: 'combobox',
                name: 'customer',
                'aria-expanded': false,
                'data-ai-guide-value': '上海华纺',
                'data-ai-guide-options': JSON.stringify([
                  '上海华纺',
                  '杭州恒源纺织',
                  '宁波瑞丰',
                  '苏州锦程',
                  '青岛海韵',
                  '广州织造',
                  '深圳新锐',
                  '北京锦绣',
                  '南京织梦',
                  '无锡纱线',
                  '常州印染',
                  '绍兴轻纺',
                  '超出第13项应被截断',
                ]),
              },
              '上海华纺',
            ),
          ),
          React.createElement(
            'div',
            { className: 'mist-field' },
            React.createElement('span', { id: 'season-field-label', className: 'mist-field-label' }, '季节'),
            React.createElement(
              'button',
              {
                type: 'button',
                role: 'combobox',
                'aria-labelledby': 'season-field-label',
                'aria-expanded': false,
                'data-ai-guide-options': 'S27\nF27\nSS27\nFW27',
                'data-ai-guide-value': 'S27',
              },
              'S27',
            ),
          ),
          React.createElement(
            Field,
            { label: 'PO / 合同号' },
            React.createElement('input', { type: 'text', defaultValue: 'PO-2026-001' }),
          ),
          React.createElement(
            Field,
            { label: '付款方式' },
            React.createElement(
              'span',
              { className: 'mist-input mist-select-field' },
              React.createElement('span', { className: 'mist-select-value', 'aria-hidden': 'true' }, 'T/T 电汇'),
              React.createElement(
                'select',
                { name: 'paymentMethod', defaultValue: 'TT' },
                React.createElement('option', { value: 'TT' }, 'T/T 电汇'),
                React.createElement('option', { value: 'LC' }, 'L/C 信用证'),
              ),
            ),
          ),
          React.createElement(
            Field,
            { label: '面料规格' },
            React.createElement(AutocompleteInput, {
              name: 'fabricSpec',
              list: 'fabric-spec-datalist',
              defaultValue: '纯棉斜纹',
            }),
            React.createElement(
              'datalist',
              { id: 'fabric-spec-datalist' },
              React.createElement('option', { value: '纯棉斜纹' }),
              React.createElement('option', { value: '人棉平纹' }),
              React.createElement('option', { value: '禁用选项', disabled: true }),
              React.createElement('option', { value: '涤棉府绸' }),
            ),
          ),
          React.createElement(
            'div',
            null,
            React.createElement(Dropdown, {
              label: '状态',
              value: status,
              onChange: setStatus,
              options: [
                { value: 'draft', label: '草稿' },
                { value: 'active', label: '履约中' },
              ],
            }),
          ),
        ),
      );
    }

    const container = render(React.createElement(OrderWizardProbe));
    for (const node of Array.from(
      container.querySelectorAll<HTMLElement>('button, input, select, [role="combobox"]'),
    )) {
      setBox(node, 160, 36);
    }

    // AutocompleteInput 应自动在 input[role="combobox"] 上挂出未禁用候选项
    const autoInput = container.querySelector<HTMLInputElement>('input[name="fabricSpec"]')!;
    expect(autoInput.dataset.aiGuideOptions).toBe(JSON.stringify(['纯棉斜纹', '人棉平纹', '涤棉府绸']));

    // Dropdown 触发按钮应挂出 data-ai-guide-options 与 data-ai-guide-value
    const dropdownBtn = container.querySelector<HTMLButtonElement>('button.mist-chip')!;
    expect(dropdownBtn.dataset.aiGuideOptions).toBe(JSON.stringify(['草稿', '履约中']));
    expect(dropdownBtn.dataset.aiGuideValue).toBe('草稿');

    const targets = scanVisibleGuideTargets(container);

    const customer = targets.find(t => t.key === 'field:customer');
    expect(customer).toBeDefined();
    expect(customer?.kind).toBe('input');
    expect(customer?.label).toBe('客户');
    expect(customer?.currentValue).toBe('上海华纺');
    expect(customer?.options).toHaveLength(12);
    expect(customer?.options?.[0]).toBe('上海华纺');
    expect(customer?.options).not.toContain('超出第13项应被截断');

    const season = targets.find(t => t.label === '季节');
    expect(season).toBeDefined();
    expect(season?.kind).toBe('input');
    expect(season?.currentValue).toBe('S27');
    expect(season?.options).toEqual(['S27', 'F27', 'SS27', 'FW27']);

    const po = targets.find(t => t.label === 'PO / 合同号');
    expect(po).toBeDefined();
    expect(po?.key).toBe('field:po-合同号');
    expect(po?.currentValue).toBe('PO-2026-001');

    const payment = targets.find(t => t.key === 'field:paymentmethod');
    expect(payment).toBeDefined();
    expect(payment?.label).toBe('付款方式');
    expect(payment?.currentValue).toBe('T/T 电汇');
    expect(payment?.options).toEqual(['T/T 电汇', 'L/C 信用证']);

    const fabricSpec = targets.find(t => t.key === 'field:fabricspec');
    expect(fabricSpec).toBeDefined();
    expect(fabricSpec?.label).toBe('面料规格');
    expect(fabricSpec?.options).toEqual(['纯棉斜纹', '人棉平纹', '涤棉府绸']);
  });
});

describe('W50 cross-page & modal auto-continuation protocol', () => {
  it('validates and forwards continueAfterMount in assistantResponse helpers while stripping it from confirm_gate', () => {
    expect(DEFAULT_CONTINUATION_SETTLE_MS).toBe(120);
    expect(MAX_CONTINUATION_ROUNDS).toBe(6);

    expect(isValidAssistantGuideStep({
      target: 'nav.orders',
      title: '前往订单页',
      tip: '打开订单列表',
      action: 'navigate',
      continueAfterMount: true,
    })).toBe(true);

    expect(isValidAssistantGuideStep({
      target: 'nav.orders',
      title: '前往订单页',
      tip: '非法类型',
      continueAfterMount: 'yes' as unknown as boolean,
    })).toBe(false);

    const parsed = parseAssistantGuideSteps({
      guideSteps: [
        { target: 'nav.orders', title: '前往订单页', tip: '进入销售订单', action: 'navigate', continueAfterMount: true },
        { target: 'orders.submit', title: '提交订单', tip: '核对确认', action: 'confirm_gate', requiresConfirm: true, continueAfterMount: true },
      ],
    });
    expect(parsed).toEqual([
      { target: 'nav.orders', title: '前往订单页', tip: '进入销售订单', action: 'navigate', continueAfterMount: true },
      { target: 'orders.submit', title: '提交订单', tip: '核对确认', action: 'confirm_gate', requiresConfirm: true },
    ]);
  });

  it('auto-continues after navigate and modal open up to 2 rounds and stops at confirm_gate', async () => {
    vi.useFakeTimers();
    let api: ReturnType<typeof useAiGuide> | null = null;
    const continuationCalls: AiGuideContinuationContext[] = [];
    const submitClicked = vi.fn();

    function MultiPageBody({
      view,
      modalOpen,
      customer,
      onOpenModal,
      onCustomerChange,
    }: {
      view: string;
      modalOpen: boolean;
      customer: string;
      onOpenModal: () => void;
      onCustomerChange: (next: string) => void;
    }) {
      api = useAiGuide();
      const rootRef = React.useRef<HTMLDivElement>(null);
      React.useLayoutEffect(() => {
        if (!rootRef.current) return;
        for (const el of rootRef.current.querySelectorAll<HTMLElement>('button, input')) {
          setBox(el, 160, 36, 40, 40);
        }
      }, [view, modalOpen]);

      return React.createElement(
        'div',
        { ref: rootRef, className: 'mist-canvas' },
        view === 'orders'
          ? React.createElement(
              'button',
              { type: 'button', 'data-ai-guide': 'orders.create', onClick: onOpenModal },
              '新建订单',
            )
          : null,
        modalOpen
          ? React.createElement(
              'div',
              { role: 'dialog', 'aria-modal': 'true' },
              React.createElement('input', {
                name: 'customer',
                'aria-label': '客户',
                value: customer,
                onChange: (e: React.ChangeEvent<HTMLInputElement>) => onCustomerChange(e.target.value),
              }),
              React.createElement(
                'button',
                { type: 'button', 'data-ai-guide': 'orders.submit', onClick: submitClicked },
                '提交订单',
              ),
            )
          : null,
      );
    }

    function MultiPageApp() {
      const [view, setView] = React.useState('home');
      const [modalOpen, setModalOpen] = React.useState(false);
      const [customer, setCustomer] = React.useState('');

      const onRequestContinuation = React.useCallback(async (ctx: AiGuideContinuationContext): Promise<AiGuideStep[] | null> => {
        continuationCalls.push(ctx);
        if (ctx.round === 1) {
          return [
            { target: 'orders.create', title: '打开新建订单', tip: '打开建单弹窗', action: 'click', continueAfterMount: true },
          ];
        }
        if (ctx.round === 2) {
          return [
            { target: 'field:customer', title: '填写客户', tip: '填入签约客户', action: 'fill', value: '北欧织造集团', inModal: true },
            { target: 'orders.submit', title: '核对提交', tip: '请核对后提交', action: 'confirm_gate', requiresConfirm: true, inModal: true },
          ];
        }
        return null;
      }, []);

      return React.createElement(
        MistRoot,
        null,
        React.createElement(
          AiGuideProvider,
          {
            scopeKey: 'ws-w50:u-1',
            currentView: view,
            agentStepDelayMs: 0,
            onNavigate: nextView => {
              window.history.replaceState(null, '', `/?view=${encodeURIComponent(nextView)}`);
              setView(nextView);
            },
            onRequestContinuation,
          },
          React.createElement(MultiPageBody, {
            view,
            modalOpen,
            customer,
            onOpenModal: () => setModalOpen(true),
            onCustomerChange: setCustomer,
          }),
        ),
      );
    }

    const container = render(React.createElement(MultiPageApp));

    act(() => {
      expect(
        api!.startGuide(
          [{ target: 'nav.orders', title: '前往订单页', tip: '进入销售订单', action: 'navigate', value: 'orders', continueAfterMount: true }],
          { intent: '去订单页新建一笔北欧织造集团的订单' },
        ),
      ).toBe(true);
    });

    // 首批 navigate 执行完成后进入 continuing，等待 450ms DOM 稳定
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(api!.agentStatus).toBe('continuing');
    expect(continuationCalls).toHaveLength(0);

    // 120ms 后触发第 1 轮续接：点击 orders.create 打开弹窗并继续第 2 轮
    await act(async () => {
      await vi.advanceTimersByTimeAsync(130);
    });
    expect(continuationCalls).toEqual([
      { intent: '去订单页新建一笔北欧织造集团的订单', round: 1, completedSteps: 1 },
    ]);

    // 再过 120ms 触发第 2 轮续接：自动填写客户并停在 confirm_gate
    await act(async () => {
      await vi.advanceTimersByTimeAsync(150);
    });
    expect(continuationCalls).toEqual([
      { intent: '去订单页新建一笔北欧织造集团的订单', round: 1, completedSteps: 1 },
      { intent: '去订单页新建一笔北欧织造集团的订单', round: 2, completedSteps: 2 },
    ]);
    expect(container.querySelector<HTMLInputElement>('input[name="customer"]')?.value).toBe('北欧织造集团');
    expect(api!.agentStatus).toBe('waiting_confirm');
    expect(submitClicked).not.toHaveBeenCalled();
  });

  it('caps automatic continuation strictly at 6 rounds to prevent infinite loops', async () => {
    vi.useFakeTimers();
    let api: ReturnType<typeof useAiGuide> | null = null;
    const views = ['orders', 'crm', 'procurement', 'shipments', 'invoices', 'customs', 'quotations'];
    const onRequestContinuation = vi.fn(async (ctx: AiGuideContinuationContext): Promise<AiGuideStep[]> => {
      const nextView = views[ctx.round % views.length];
      return [
        { target: `nav.${nextView}`, title: `继续切页 ${ctx.round}`, tip: '模拟长链多轮续接', action: 'navigate', value: nextView, continueAfterMount: true },
      ];
    });

    function Harness() {
      api = useAiGuide();
      return React.createElement('div', { className: 'mist-canvas' });
    }

    render(
      React.createElement(
        MistRoot,
        null,
        React.createElement(
          AiGuideProvider,
          {
            scopeKey: 'ws-w50:cap',
            agentStepDelayMs: 0,
            onNavigate: nextView => {
              window.history.replaceState(null, '', `/?view=${encodeURIComponent(nextView)}`);
            },
            onRequestContinuation,
          },
          React.createElement(Harness),
        ),
      ),
    );

    act(() => {
      api!.startGuide(
        [{ target: 'nav.orders', title: '切页', tip: '进入订单', action: 'navigate', value: 'orders', continueAfterMount: true }],
        { intent: '反复切页测试' },
      );
    });

    await act(async () => {
      await vi.advanceTimersByTimeAsync(6500);
    });

    // 严格封顶 6 轮（round 1..6），绝不进入第 7 轮
    expect(onRequestContinuation).toHaveBeenCalledTimes(6);
    expect(onRequestContinuation.mock.calls.map(c => c[0].round)).toEqual([1, 2, 3, 4, 5, 6]);
    expect(api!.agentStatus).toBe('completed');
    expect(api!.activeGuide).toBeNull();
  });

  it('prioritizes intent-matched options and appends truncation summary for long select lists', () => {
    const form = document.createElement('div');
    form.className = 'mist-canvas';
    const label = document.createElement('label');
    label.textContent = '国家';
    const select = document.createElement('select');
    select.name = 'country';
    for (let i = 1; i <= 24; i++) {
      const opt = document.createElement('option');
      opt.value = `C${i}`;
      opt.textContent = `国家${i}`;
      select.appendChild(opt);
    }
    const sweden = document.createElement('option');
    sweden.value = 'SE';
    sweden.textContent = '瑞典';
    select.appendChild(sweden);
    label.appendChild(select);
    form.appendChild(label);
    document.body.appendChild(form);
    vi.spyOn(select, 'getBoundingClientRect').mockReturnValue({
      left: 10, top: 10, width: 120, height: 32, right: 130, bottom: 42, x: 10, y: 10, toJSON: () => ({}),
    } as DOMRect);

    try {
      const targets = scanVisibleGuideTargets(form, '国家填瑞典');
      const country = targets.find(t => t.key === 'field:country');
      expect(country?.options?.[0]).toBe('瑞典');
      expect(country?.options).toHaveLength(12);
      expect(country?.options?.[11]).toContain('共 25 项');
    } finally {
      form.remove();
    }
  });

  it('never triggers or applies continuation after the user clicks takeover during settle wait or in-flight request', async () => {
    vi.useFakeTimers();
    let api: ReturnType<typeof useAiGuide> | null = null;

    // 场景 A：在 450ms settle 等待期内点「我来接管」，绝不触发 onRequestContinuation
    const neverCalled = vi.fn(async (): Promise<AiGuideStep[]> => [
      { target: 'field:note', title: '填备注', tip: '不应执行', action: 'fill', value: '不应该写入' },
    ]);

    function TakeoverBody({
      note,
      onNoteChange,
    }: {
      note: string;
      onNoteChange: (next: string) => void;
    }) {
      api = useAiGuide();
      const inputRef = React.useRef<HTMLInputElement>(null);
      React.useLayoutEffect(() => {
        if (inputRef.current) setBox(inputRef.current, 160, 36, 40, 40);
      }, []);
      return React.createElement(
        'div',
        { className: 'mist-canvas' },
        React.createElement('input', {
          ref: inputRef,
          name: 'note',
          value: note,
          onChange: (e: React.ChangeEvent<HTMLInputElement>) => onNoteChange(e.target.value),
        }),
      );
    }

    function TakeoverHarness({
      onContinue,
    }: {
      onContinue: (ctx: AiGuideContinuationContext) => Promise<AiGuideStep[] | null | void>;
    }) {
      const [note, setNote] = React.useState('');

      return React.createElement(
        MistRoot,
        null,
        React.createElement(
          AiGuideProvider,
          {
            scopeKey: 'ws-w50:takeover',
            agentStepDelayMs: 0,
            onNavigate: nextView => {
              window.history.replaceState(null, '', `/?view=${encodeURIComponent(nextView)}`);
            },
            onRequestContinuation: onContinue,
          },
          React.createElement(TakeoverBody, { note, onNoteChange: setNote }),
        ),
      );
    }

    const containerA = render(React.createElement(TakeoverHarness, { onContinue: neverCalled }));
    act(() => {
      api!.startGuide(
        [{ target: 'nav.orders', title: '前往订单', tip: '切页', action: 'navigate', value: 'orders', continueAfterMount: true }],
        { intent: '接管中断测试' },
      );
    });
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(api!.agentStatus).toBe('continuing');

    // 在 60ms（120ms settle 窗口内）时用户点「我来接管」
    await act(async () => {
      await vi.advanceTimersByTimeAsync(60);
      api!.takeoverGuide();
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1000);
    });
    expect(neverCalled).not.toHaveBeenCalled();
    expect(api!.agentStatus).toBe('taken_over');
    expect(containerA.querySelector<HTMLInputElement>('input[name="note"]')?.value).toBe('');

    // 场景 B：onRequestContinuation 已发出但尚未返回，期间用户点「我来接管」，返回后也绝不执行
    let resolveInFlight: ((steps: AiGuideStep[]) => void) | null = null;
    const inFlightContinuation = vi.fn(
      () => new Promise<AiGuideStep[]>(resolve => {
        resolveInFlight = resolve;
      }),
    );

    window.history.replaceState(null, '', '/');
    const containerB = render(React.createElement(TakeoverHarness, { onContinue: inFlightContinuation }));
    act(() => {
      api!.startGuide(
        [{ target: 'nav.orders', title: '前往订单', tip: '切页', action: 'navigate', value: 'orders', continueAfterMount: true }],
        { intent: '在途接管测试' },
      );
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(460);
    });
    expect(inFlightContinuation).toHaveBeenCalledTimes(1);

    // 请求在途期间用户接管，随后后端返回填表步骤
    await act(async () => {
      api!.takeoverGuide();
      resolveInFlight?.([
        { target: 'field:note', title: '填备注', tip: '不应执行', action: 'fill', value: '越权延迟写入' },
      ]);
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(api!.agentStatus).toBe('taken_over');
    expect(api!.activeGuide).toBeNull();
    expect(containerB.querySelector<HTMLInputElement>('input[name="note"]')?.value).toBe('');
  });
});

describe('W55 silky AiGuideOverlay auto-run presentation', () => {
  it('hides bulky mist-guide-card during auto fill/select/click while keeping cursor, spotlight, action badge and top bar; shows card on navigate, waiting_confirm and paused', () => {
    function OverlayHarness({
      step,
      agentStatus,
    }: {
      step: AiGuideStep;
      agentStatus: 'running' | 'continuing' | 'waiting_confirm' | 'paused';
    }) {
      const targetRef = React.useRef<HTMLInputElement>(null);
      React.useLayoutEffect(() => {
        if (targetRef.current) setBox(targetRef.current, 180, 36, 120, 120);
      }, []);
      return React.createElement(
        MistRoot,
        null,
        React.createElement('input', {
          ref: targetRef,
          'data-ai-guide': step.target,
          'aria-label': '目标控件',
        }),
        React.createElement(AiGuideOverlay, {
          steps: [step, { target: 'crm.submit', title: '确认提交', tip: '请核对', action: 'confirm_gate', requiresConfirm: true }],
          activeIndex: 0,
          onStepChange: () => {},
          onClose: () => {},
          agentMode: true,
          agentStatus,
          onPauseAgent: () => {},
          onResumeAgent: () => {},
          onTakeoverAgent: () => {},
        }),
      );
    }

    // 1. fill 运行中：隐藏大浮卡，仅展示极光指针 + Focus 光圈 + 精炼微气泡 + 顶部状态条
    const c1 = render(React.createElement(OverlayHarness, {
      step: { target: 'crm.name', title: '填写客户名称', tip: '自动填表', action: 'fill', value: '北欧测试服饰' },
      agentStatus: 'running',
    }));
    expect(document.body.querySelector('.mist-guide-card')).toBeNull();
    expect(document.body.querySelector('.mist-ui-agent-bar')).not.toBeNull();
    expect(document.body.querySelector('.mist-guide-spotlight')).not.toBeNull();
    expect(document.body.querySelector('.mist-ai-cursor')).not.toBeNull();
    expect(document.body.querySelector('.mist-ai-guide-action-badge')?.textContent).toBe('正在填入：北欧测试服饰');
    c1.remove();
    cleanups.pop()?.();

    // 2. select 续接运行中：隐藏大浮卡，显示「正在选择：瑞典」
    const c2 = render(React.createElement(OverlayHarness, {
      step: { target: 'crm.country', title: '选择国家', tip: '选择国家', action: 'select', value: '瑞典' },
      agentStatus: 'continuing',
    }));
    expect(document.body.querySelector('.mist-guide-card')).toBeNull();
    expect(document.body.querySelector('.mist-ai-guide-action-badge')?.textContent).toBe('正在选择：瑞典');
    c2.remove();
    cleanups.pop()?.();

    // 3. click 运行中：隐藏大浮卡，显示「正在打开：新建客户」
    const c3 = render(React.createElement(OverlayHarness, {
      step: { target: 'crm.create', title: '打开新建客户', tip: '展开表单', action: 'click' },
      agentStatus: 'running',
    }));
    expect(document.body.querySelector('.mist-guide-card')).toBeNull();
    expect(document.body.querySelector('.mist-ai-guide-action-badge')?.textContent).toBe('正在打开：新建客户');
    c3.remove();
    cleanups.pop()?.();

    // 4. navigate 多页巡览：保留大浮卡让用户看清每页讲解
    const c4 = render(React.createElement(OverlayHarness, {
      step: { target: 'nav.orders', title: '前往销售订单', tip: '这里是销售订单总览页。', action: 'navigate', value: 'orders' },
      agentStatus: 'running',
    }));
    expect(document.body.querySelector('.mist-guide-card')).not.toBeNull();
    expect(document.body.querySelector('.mist-guide-card')?.textContent).toContain('这里是销售订单总览页');
    c4.remove();
    cleanups.pop()?.();

    // 5. waiting_confirm 与 paused：清晰展示大浮卡供核对与点击继续/接管
    const c5 = render(React.createElement(OverlayHarness, {
      step: { target: 'crm.payment', title: '选择付款方式', tip: '请从相近项选择', action: 'highlight' },
      agentStatus: 'waiting_confirm',
    }));
    expect(document.body.querySelector('.mist-guide-card')).not.toBeNull();
    expect(document.body.querySelector('.mist-guide-card')?.textContent).toContain('继续下一步');
    expect(document.body.querySelector('.mist-guide-card')?.textContent).toContain('我来接管');
    c5.remove();
    cleanups.pop()?.();

    const c6 = render(React.createElement(OverlayHarness, {
      step: { target: 'crm.name', title: '填写客户名称', tip: '已暂停', action: 'fill', value: '北欧测试服饰' },
      agentStatus: 'paused',
    }));
    expect(document.body.querySelector('.mist-guide-card')).not.toBeNull();
    expect(document.body.querySelector('.mist-guide-card')?.textContent).toContain('继续下一步');
    expect(document.body.querySelector('.mist-guide-card')?.textContent).toContain('我来接管');
    c6.remove();
    cleanups.pop()?.();
  });

  it('exposes data-status="continuing" on top agent bar, scans role="switch" controls, and cleanly dismisses spotlight on confirm-gate click', async () => {
    // 1. scanVisibleGuideTargets captures button[role="switch"] with currentValue
    const root = document.createElement('div');
    root.className = 'mist-root';
    const canvas = document.createElement('main');
    canvas.className = 'mist-canvas';
    const switchBtn = document.createElement('button');
    switchBtn.type = 'button';
    switchBtn.setAttribute('role', 'switch');
    switchBtn.setAttribute('aria-checked', 'true');
    switchBtn.setAttribute('aria-label', '自动收件开关');
    setBox(switchBtn, 80, 28, 24, 24);
    canvas.append(switchBtn);
    root.append(canvas);
    document.body.append(root);
    cleanups.push(() => root.remove());

    const scanned = scanVisibleGuideTargets(root);
    const switchDesc = scanned.find(t => t.label === '自动收件开关');
    expect(switchDesc).toBeTruthy();
    expect(switchDesc?.kind).toBe('input');
    expect(switchDesc?.currentValue).toBe('true');

    // 2. Top agent bar sets both data-status="continuing" and data-agent-status="continuing"
    function ConfirmGateHarness() {
      const [status, setStatus] = React.useState<'continuing' | 'waiting_confirm' | 'completed'>('continuing');
      const [showSubmit, setShowSubmit] = React.useState(true);
      const [gateCompleted, setGateCompleted] = React.useState(0);
      const btnRef = React.useRef<HTMLButtonElement>(null);
      React.useLayoutEffect(() => {
        if (btnRef.current) setBox(btnRef.current, 140, 36, 120, 120);
      }, [showSubmit]);
      return React.createElement(
        MistRoot,
        null,
        React.createElement(
          'div',
          null,
          showSubmit
            ? React.createElement(
                'button',
                {
                  ref: btnRef,
                  type: 'button',
                  'data-ai-guide': 'order.submit',
                  onClick: () => setShowSubmit(false),
                },
                '提交订单',
              )
            : null,
          React.createElement('button', { type: 'button', 'data-testid': 'to-gate', onClick: () => setStatus('waiting_confirm') }, '进入门禁'),
          React.createElement('output', { 'data-testid': 'gate-count' }, String(gateCompleted)),
          React.createElement(AiGuideOverlay, {
            steps: [{ target: 'order.submit', title: '确认提交', tip: '核对无误后点击提交', action: 'confirm_gate', requiresConfirm: true }],
            activeIndex: 0,
            onStepChange: () => {},
            onClose: () => setStatus('completed'),
            agentMode: true,
            agentStatus: status,
            advanceDelayMs: 40,
            onConfirmGateComplete: () => {
              setGateCompleted(c => c + 1);
              setStatus('completed');
            },
          }),
        ),
      );
    }

    vi.useFakeTimers();
    try {
      const container = render(React.createElement(ConfirmGateHarness));
      const bar = document.body.querySelector<HTMLElement>('.mist-ui-agent-bar');
      expect(bar?.getAttribute('data-status')).toBe('continuing');
      expect(bar?.getAttribute('data-agent-status')).toBe('continuing');

      // Switch to waiting_confirm and click target submit button (which unmounts immediately)
      act(() => {
        container.querySelector<HTMLButtonElement>('[data-testid="to-gate"]')?.click();
      });
      expect(document.body.querySelector('.mist-guide-spotlight')).not.toBeNull();
      act(() => {
        container.querySelector<HTMLButtonElement>('[data-ai-guide="order.submit"]')?.click();
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(60);
      });
      // Confirm gate callback fired reliably even when target unmounted, and no spotlight/cursor/bar remains
      expect(container.querySelector('[data-testid="gate-count"]')?.textContent).toBe('1');
      expect(document.body.querySelector('.mist-guide-spotlight')).toBeNull();
      expect(document.body.querySelector('.mist-ai-cursor')).toBeNull();
      expect(document.body.querySelector('.mist-ui-agent-bar')).toBeNull();
      container.remove();
      cleanups.pop()?.();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('W58 Track B: checkbox scanning, rich control scanner, multi-row dedup & continuation recovery/breaker', () => {
  it('P0-2 & P1-1: scans .mist-check checkboxes, tabs, ChoiceCards radios, pressed chips, dynamic add-row buttons, clickable rows (capped at 5), dedups duplicate field: keys, and respects data-ai-guide-ignore', () => {
    const host = render(
      React.createElement(
        MistRoot,
        null,
        React.createElement(
          'main',
          { className: 'mist-canvas' },
          React.createElement(Checkbox, { label: '含税报价', checked: true, onChange: () => {} }),
          React.createElement(
            'div',
            { role: 'tablist' },
            React.createElement('button', { type: 'button', role: 'tab', 'aria-selected': 'true' }, '概览页签'),
            React.createElement('button', { type: 'button', role: 'tab', 'aria-selected': 'false' }, '明细页签'),
          ),
          React.createElement(ChoiceCards, {
            ariaLabel: '运输方式',
            value: 'sea',
            onChange: () => {},
            options: [
              { value: 'sea', title: '海运' },
              { value: 'air', title: '空运' },
            ],
          }),
          React.createElement('button', { type: 'button', className: 'mist-chip', 'aria-pressed': 'true' }, '待审批筛选项'),
          React.createElement('button', { type: 'button' }, '新增一行'),
          React.createElement('button', { type: 'button', 'data-ai-guide-ignore': 'true' }, '忽略的日期触发器'),
          // Duplicate multi-row fields with the same aria-label
          React.createElement('input', { type: 'number', 'aria-label': '数量', defaultValue: '100' }),
          React.createElement('input', { type: 'number', 'aria-label': '数量', defaultValue: '250' }),
          // 10 clickable DataTable rows -> capped at 8
          ...Array.from({ length: 10 }, (_, i) =>
            React.createElement(
              'div',
              { key: `row-${i}`, role: 'row', 'data-clickable': 'true' },
              `模拟记录行 ${i + 1}`,
            ),
          ),
        ),
      ),
    );

    const root = host.querySelector<HTMLElement>('.mist-root')!;
    for (const el of Array.from(root.querySelectorAll<HTMLElement>('button, input, label.mist-check, [role="row"]'))) {
      if (el instanceof HTMLInputElement && el.type === 'checkbox') {
        el.style.opacity = '0';
        setBox(el, 1, 1, 20, 20);
      } else {
        setBox(el, 120, 32, 20, 20);
      }
    }

    const targets = scanVisibleGuideTargets(root);
    // P0-2: Checkbox scanned with true currentValue
    const checkTarget = targets.find(t => t.label === '含税报价');
    expect(checkTarget).toBeTruthy();
    expect(checkTarget?.kind).toBe('input');
    expect(checkTarget?.currentValue).toBe('true');

    // P1-1: Tabs, ChoiceCards radio with aria-checked, pressed chip, add-row button
    expect(targets.find(t => t.label === '概览页签' && t.kind === 'tab')?.active).toBe(true);
    expect(targets.find(t => t.label === '海运')?.active).toBe(true);
    expect(targets.find(t => t.label === '空运')).toBeTruthy();
    expect(targets.find(t => t.label === '空运')?.active).toBeFalsy();
    expect(targets.find(t => t.label === '待审批筛选项')?.active).toBe(true);
    expect(targets.find(t => t.label === '新增一行')).toBeTruthy();

    // P1-1: data-ai-guide-ignore is skipped
    expect(targets.find(t => t.label === '忽略的日期触发器')).toBeUndefined();

    // P1-1: Duplicate field: keys receive #2 suffix instead of being silently dropped, and resolveGuideElement hits the 2nd input
    const qtyTargets = targets.filter(t => t.key === 'field:数量' || t.key.startsWith('field:数量#'));
    expect(qtyTargets.map(t => t.key)).toEqual(['field:数量', 'field:数量#2']);
    expect(qtyTargets.map(t => t.label)).toEqual(['数量', '数量 #2']);
    expect(qtyTargets.map(t => t.currentValue)).toEqual(['100', '250']);
    const firstInput = resolveGuideElement('field:数量', root) as HTMLInputElement | null;
    const secondInput = resolveGuideElement('field:数量#2', root) as HTMLInputElement | null;
    expect(firstInput?.value).toBe('100');
    expect(secondInput?.value).toBe('250');

    // P1-1: Clickable rows are scanned and capped at 8
    const rowTargets = targets.filter(t => t.label.startsWith('模拟记录行 '));
    expect(rowTargets).toHaveLength(8);
  });

  it('P0-3: enters visible error state with Retry/Exit on empty continuation or thrown error, and clears activeGuide cleanly on Exit', async () => {
    vi.useFakeTimers();
    try {
      let api!: ReturnType<typeof useAiGuide>;
      let continueAttempt = 0;
      const onRequestContinuation = vi.fn(async (_ctx: AiGuideContinuationContext) => {
        continueAttempt++;
        if (continueAttempt === 1) return [] as AiGuideStep[]; // empty steps -> must NOT silently vanish
        if (continueAttempt === 2) throw new Error('续接网络中断');
        return [{ target: 'orders.note', title: '填写备注', tip: '填好备注', action: 'fill' as const, value: '重试成功' }];
      });

      function Harness() {
        api = useAiGuide();
        const openRef = React.useRef<HTMLButtonElement>(null);
        const noteRef = React.useRef<HTMLInputElement>(null);
        React.useLayoutEffect(() => {
          if (openRef.current) setBox(openRef.current, 120, 34, 40, 40);
          if (noteRef.current) setBox(noteRef.current, 180, 34, 40, 100);
        }, []);
        return React.createElement(
          'main',
          { className: 'mist-canvas' },
          React.createElement('button', { ref: openRef, type: 'button', 'data-ai-guide': 'orders.open' }, '展开表单'),
          React.createElement('input', { ref: noteRef, 'data-ai-guide': 'orders.note', 'aria-label': '备注' }),
        );
      }

      const host = render(
        React.createElement(
          MistRoot,
          null,
          React.createElement(
            AiGuideProvider,
            {
              scopeKey: 'w58:p0-3',
              currentView: 'orders',
              agentStepDelayMs: 0,
              continuationSettleMs: 10,
              onRequestContinuation,
            },
            React.createElement(Harness),
          ),
        ),
      );

      act(() => {
        api.startGuide(
          [{ target: 'orders.open', title: '展开表单', tip: '点击展开', action: 'click', continueAfterMount: true }],
          { intent: '填写订单备注' },
        );
      });
      await act(async () => { await vi.advanceTimersByTimeAsync(120); });

      // Attempt 1 returned empty steps -> transitions into visible error bar instead of silent vanishing
      expect(api.agentStatus).toBe('error');
      const bar1 = document.body.querySelector<HTMLElement>('.mist-ui-agent-bar');
      expect(bar1?.getAttribute('data-status')).toBe('error');
      expect(bar1?.textContent).toContain('界面未出现下一步控件');

      // Click Retry -> Attempt 2 throws network error -> shows thrown Chinese error message
      const retry1 = Array.from(bar1!.querySelectorAll<HTMLButtonElement>('button')).find(b => b.textContent?.trim() === '重试')!;
      act(() => retry1.click());
      await act(async () => { await vi.advanceTimersByTimeAsync(120); });
      expect(api.agentStatus).toBe('error');
      expect(document.body.querySelector('.mist-ui-agent-bar')?.textContent).toContain('续接网络中断');

      // Click Exit -> cleanly wipes activeGuide and bar so capsule never sticks on "引导中"
      const exitBtn = Array.from(document.body.querySelectorAll<HTMLButtonElement>('.mist-ui-agent-bar button')).find(b => b.textContent?.trim() === '退出')!;
      act(() => exitBtn.click());
      expect(api.activeGuide).toBeNull();
      expect(api.agentStatus).toBe('idle');
      expect(document.body.querySelector('.mist-ui-agent-bar')).toBeNull();
      expect(host).toBeTruthy();
    } finally {
      vi.useRealTimers();
    }
  });

  it('P0-3: breaks cross-round duplicate stagnant loop immediately on 2nd identical action with unchanged page target signature', async () => {
    vi.useFakeTimers();
    try {
      let api!: ReturnType<typeof useAiGuide>;
      const onRequestContinuation = vi.fn(async () => [
        { target: 'orders.noop', title: '打开无变化按钮', tip: '继续点击', action: 'click' as const, continueAfterMount: true },
      ]);

      function StagnantHarness() {
        api = useAiGuide();
        const btnRef = React.useRef<HTMLButtonElement>(null);
        React.useLayoutEffect(() => {
          if (btnRef.current) setBox(btnRef.current, 120, 34, 40, 40);
        }, []);
        return React.createElement(
          'main',
          { className: 'mist-canvas' },
          React.createElement('button', { ref: btnRef, type: 'button', 'data-ai-guide': 'orders.noop' }, '展开选项'),
        );
      }

      render(
        React.createElement(
          MistRoot,
          null,
          React.createElement(
            AiGuideProvider,
            {
              scopeKey: 'w58:breaker',
              currentView: 'orders',
              agentStepDelayMs: 0,
              continuationSettleMs: 10,
              onRequestContinuation,
            },
            React.createElement(StagnantHarness),
          ),
        ),
      );

      act(() => {
        api.startGuide(
          [{ target: 'orders.noop', title: '打开无变化按钮', tip: '点击', action: 'click', continueAfterMount: true }],
          { intent: '重复停滞保护测试' },
        );
      });
      await act(async () => { await vi.advanceTimersByTimeAsync(200); });

      // Called continuation once, detected exact same (view, action, target, value) with unchanged DOM signature -> halted immediately (1 call, NOT 4 rounds)
      expect(onRequestContinuation).toHaveBeenCalledTimes(1);
      expect(api.agentStatus).toBe('error');
      expect(document.body.querySelector('.mist-ui-agent-bar')?.textContent).toContain('连续尝试操作同一无变化控件');
    } finally {
      vi.useRealTimers();
    }
  });

  it('W66 P0-1: synchronously clears guide/continuation on scope change, cancels pending settle, and prevents resurrection on late DOM mutation', async () => {
    vi.useFakeTimers();
    try {
      let api!: ReturnType<typeof useAiGuide>;
      const onRequestContinuation = vi.fn(async () => [
        { target: 'orders.after', title: '不应执行', tip: '不应执行', action: 'click' as const },
      ]);

      function ScopeHarness() {
        api = useAiGuide();
        const btnRef = React.useRef<HTMLButtonElement>(null);
        React.useLayoutEffect(() => {
          if (btnRef.current) setBox(btnRef.current, 120, 34, 40, 40);
        }, []);
        return React.createElement(
          'main',
          { className: 'mist-canvas' },
          React.createElement('button', { ref: btnRef, type: 'button', 'data-ai-guide': 'orders.open' }, '打开'),
        );
      }

      const mountAt = (scopeKey: string, currentView: string) =>
        React.createElement(
          MistRoot,
          null,
          React.createElement(
            AiGuideProvider,
            {
              scopeKey,
              currentView,
              agentStepDelayMs: 0,
              continuationSettleMs: 5000,
              onRequestContinuation,
            },
            React.createElement(ScopeHarness),
          ),
        );

      const container = document.createElement('div');
      document.body.append(container);
      const testRoot: Root = createRoot(container);
      cleanups.push(() => {
        act(() => testRoot.unmount());
        container.remove();
      });
      act(() => testRoot.render(mountAt('w66:user-a', 'orders')));
      act(() => {
        api.startGuide(
          [{ target: 'orders.open', title: '打开', tip: '点击', action: 'click', continueAfterMount: true }],
          { intent: '跨账号防复活测试' },
        );
      });
      await act(async () => { await vi.advanceTimersByTimeAsync(10); });
      expect(api.agentStatus).toBe('continuing');

      // Switch scope AND view simultaneously while continuation settle timer is pending
      act(() => testRoot.render(mountAt('w66:user-b', 'customers')));
      expect(api.activeGuide).toBeNull();
      expect(api.agentStatus).toBe('idle');
      await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
      expect(onRequestContinuation).not.toHaveBeenCalled();
      expect(api.activeGuide).toBeNull();

      // Non-agent guide waiting for lazy DOM mount must NOT resurrect after scope switch + mutation
      act(() => {
        api.startGuide([{ target: 'orders.open', title: '指引', tip: '查看' }]);
      });
      act(() => testRoot.render(mountAt('w66:user-b', 'orders/detail')));
      act(() => testRoot.render(mountAt('w66:user-c', 'orders/detail')));
      const lateBtn = document.createElement('button');
      lateBtn.setAttribute('data-ai-guide', 'customers.create');
      lateBtn.textContent = '新建客户';
      setBox(lateBtn, 120, 34, 40, 40);
      await act(async () => {
        container.querySelector('.mist-canvas')?.appendChild(lateBtn);
        await vi.advanceTimersByTimeAsync(2000);
      });
      expect(api.activeGuide).toBeNull();

      // Explicit stop/takeover clears retrySource so retryGuide cannot resurrect
      act(() => {
        api.startGuide(
          [{ target: 'orders.open', title: '打开', tip: '点击', action: 'click', continueAfterMount: true }],
          { intent: '停止后不可重试' },
        );
      });
      await act(async () => { await vi.advanceTimersByTimeAsync(10); });
      act(() => api.stopGuide());
      act(() => api.retryGuide());
      await act(async () => { await vi.advanceTimersByTimeAsync(6000); });
      expect(onRequestContinuation).not.toHaveBeenCalled();
      expect(api.activeGuide).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it('W173 P2-9 & NIT-14: passes currentView to overlay, rAF-throttles MutationObserver adoption, and masks secret text inputs without masking tokenCount', async () => {
    // 1) NIT-14: mask secret-like text inputs while keeping tokenCount/token_usage
    const root = document.createElement('div');
    root.className = 'mist-canvas';
    const makeInput = (attrs: Record<string, string>, val: string) => {
      const input = document.createElement('input');
      input.type = 'text';
      input.value = val;
      for (const [k, v] of Object.entries(attrs)) input.setAttribute(k, v);
      setBox(input, 180, 36, 40, 40);
      root.append(input);
      return input;
    };
    makeInput({ 'data-ai-guide': 'f.apiKey', name: 'apiKey' }, 'sk-live-123');
    makeInput({ 'data-ai-guide': 'f.api_key', name: 'openai_api_key' }, 'sk-456');
    makeInput({ 'data-ai-guide': 'f.secret', id: 'clientSecret' }, 'sec-789');
    makeInput({ 'data-ai-guide': 'f.token', 'aria-label': 'Access Token' }, 'tok-abc');
    makeInput({ 'data-ai-guide': 'f.passwd', name: 'user_passwd' }, 'pw-xyz');
    makeInput({ 'data-ai-guide': 'f.tokenCount', name: 'tokenCount' }, '42');
    makeInput({ 'data-ai-guide': 'f.tokenUsage', id: 'token_usage' }, '1280');
    document.body.append(root);
    try {
      const scanned = scanVisibleGuideTargets(root);
      const byKey = new Map(scanned.map(item => [item.key, item]));
      expect(byKey.get('f.apiKey')?.currentValue).toBeUndefined();
      expect(byKey.get('f.api_key')?.currentValue).toBeUndefined();
      expect(byKey.get('f.secret')?.currentValue).toBeUndefined();
      expect(byKey.get('f.token')?.currentValue).toBeUndefined();
      expect(byKey.get('f.passwd')?.currentValue).toBeUndefined();
      expect(byKey.get('f.tokenCount')?.currentValue).toBe('42');
      expect(byKey.get('f.tokenUsage')?.currentValue).toBe('1280');
    } finally {
      root.remove();
    }

    // 2) P2-9a: AiGuideProvider forwards currentView to AiGuideOverlay so mismatched step.view suppresses stale spotlight
    // without relying on lastShownStepKeyRef (stepIdentityKey changes from '0:first.btn:orders' to '1:shared.btn:orders')
    const hostDiv = document.createElement('div');
    document.body.append(hostDiv);
    const localRoot = createRoot(hostDiv);
    let api: ReturnType<typeof useAiGuide> | null = null;
    function ViewHarness({ view, mountBtn = true, mountFirst = false }: { view: string; mountBtn?: boolean; mountFirst?: boolean }) {
      const Inner = () => {
        api = useAiGuide();
        return null;
      };
      return React.createElement(
        MistRoot,
        null,
        React.createElement(
          AiGuideProvider,
          { scopeKey: 'w173:u1', currentView: view },
          React.createElement(
            'div',
            { className: 'mist-canvas' },
            mountFirst
              ? React.createElement('button', {
                  type: 'button',
                  'data-ai-guide': 'first.btn',
                  ref: (el: HTMLElement | null) => { if (el) setBox(el, 120, 36, 80, 80); },
                }, '第一步按钮')
              : null,
            mountBtn
              ? React.createElement('button', {
                  type: 'button',
                  'data-ai-guide': 'shared.btn',
                  ref: (el: HTMLElement | null) => { if (el) setBox(el, 120, 36, 80, 80); },
                }, '共享按钮')
              : null,
            React.createElement(Inner),
          ),
        ),
      );
    }
    act(() => {
      localRoot.render(React.createElement(ViewHarness, { view: 'orders', mountFirst: true, mountBtn: false }));
    });
    act(() => {
      api!.startGuide([
        { target: 'first.btn', title: '第一步', tip: '提示', view: 'orders' },
        { target: 'shared.btn', title: '第二步', tip: '提示', view: 'orders' },
      ]);
    });
    expect(api!.activeGuide).not.toBeNull();
    expect(document.querySelector('.mist-guide-spotlight')?.getAttribute('data-ai-guide-spotlight')).toBe('first.btn');
    // Switch activeIndex 0 -> 1 AND view 'orders' -> 'customs' while mounting shared.btn:
    // stepIdentityKey differs from lastShownStepKeyRef, target is not nav.*, awaitingTarget is true,
    // so ONLY isStepViewMismatched('orders', 'customs') can suppress the spotlight.
    act(() => {
      api!.setStepIndex(1);
      localRoot.render(React.createElement(ViewHarness, { view: 'customs', mountFirst: false, mountBtn: true }));
    });
    expect(api!.activeGuide).not.toBeNull();
    expect(document.querySelector('[data-ai-guide="shared.btn"]')).not.toBeNull();
    expect(document.querySelector('.mist-guide-spotlight')).toBeNull();

    // 3) P2-9b: MutationObserver during cross-page transition is rAF-throttled and cancelled on cleanup
    const rafCallbacks = new Map<number, FrameRequestCallback>();
    let seq = 1;
    const rafSpy = vi.spyOn(window, 'requestAnimationFrame').mockImplementation(cb => {
      const id = seq++;
      rafCallbacks.set(id, cb);
      return id;
    });
    const cancelSpy = vi.spyOn(window, 'cancelAnimationFrame').mockImplementation(id => {
      rafCallbacks.delete(id);
    });
    const observers: Array<{ trigger: () => void; disconnected: boolean }> = [];
    const OriginalMO = globalThis.MutationObserver;
    class MockMO {
      entry: { trigger: () => void; disconnected: boolean };
      constructor(cb: MutationCallback) {
        this.entry = { trigger: () => cb([], this as unknown as MutationObserver), disconnected: false };
        observers.push(this.entry);
      }
      observe() {}
      disconnect() { this.entry.disconnected = true; }
      takeRecords() { return []; }
    }
    (globalThis as any).MutationObserver = MockMO;
    try {
      act(() => localRoot.render(React.createElement(ViewHarness, { view: 'orders', mountFirst: true, mountBtn: false })));
      act(() => {
        api!.startGuide([{ target: 'first.btn', title: '订单', tip: '提示', view: 'orders' }]);
      });
      expect(api!.activeGuide).not.toBeNull();
      act(() => localRoot.render(React.createElement(ViewHarness, { view: 'customs', mountFirst: false, mountBtn: false })));
      const activeObservers = observers.filter(o => !o.disconnected);
      expect(activeObservers.length).toBeGreaterThan(0);
      const beforeRaf = rafSpy.mock.calls.length;
      for (let i = 0; i < 4; i++) activeObservers.forEach(o => o.trigger());
      expect(rafSpy.mock.calls.length - beforeRaf).toBe(activeObservers.length);
      const pendingIds = Array.from(rafCallbacks.keys());
      expect(pendingIds.length).toBeGreaterThan(0);
      act(() => localRoot.unmount());
      hostDiv.remove();
      for (const id of pendingIds) expect(cancelSpy).toHaveBeenCalledWith(id);
    } finally {
      (globalThis as any).MutationObserver = OriginalMO;
      rafSpy.mockRestore();
      cancelSpy.mockRestore();
    }
  });

  it('W174: normalizes previously reversed aliases and cost-accounting to canonical frontend routes', () => {
    expect(normalizeGuideView('home')).toBe('cockpit');
    expect(normalizeGuideView('cockpit')).toBe('cockpit');
    expect(normalizeGuideView('')).toBe('cockpit');
    expect(normalizeGuideView('documents')).toBe('document-center');
    expect(normalizeGuideView('document')).toBe('document-center');
    expect(normalizeGuideView('documents/archive')).toBe('document-center');
    expect(normalizeGuideView('documents:letterhead')).toBe('document-center:letterhead');
    expect(normalizeGuideView('tools')).toBe('business-tools');
    expect(normalizeGuideView('business-tools')).toBe('business-tools');
    expect(normalizeGuideView('tools/calc')).toBe('business-tools');
    expect(normalizeGuideView('cost-accounting')).toBe('bom');
    expect(normalizeGuideView('cost-accounting:orders')).toBe('bom:orders');
    expect(normalizeGuideView('cost')).toBe('bom');
    expect(normalizeGuideView('costing')).toBe('bom');
    expect(normalizeGuideView('orders/create')).toBe('orders/new');
    expect(normalizeGuideView('order-create')).toBe('orders/new');
    expect(normalizeGuideView('development/create')).toBe('development/new');

    expect(isArrivedNavStep({ target: 'nav.cockpit', title: '首页', tip: '进入首页' }, 'home')).toBe(true);
    expect(isArrivedNavStep({ target: 'nav.home', title: '首页', tip: '进入首页' }, 'cockpit')).toBe(true);
    expect(isArrivedNavStep({ target: 'nav.document-center', title: '单证', tip: '进入单证' }, 'documents')).toBe(true);
    expect(isArrivedNavStep({ target: 'nav.business-tools', title: '工具', tip: '进入工具' }, 'tools')).toBe(true);
    expect(isArrivedNavStep({ target: 'nav.cost-accounting', title: '核算', tip: '进入核算' }, 'bom')).toBe(true);

    // SHOULD_FIX #2: colon-only or protocol URLs fall back cleanly without dangling section
    expect(normalizeGuideView(':plans')).toBe('cockpit');
    expect(normalizeGuideView('/:plans')).toBe('cockpit');
    expect(normalizeGuideView('https://evil.com')).toBe('cockpit');

    // BLOCKER #3: AiGuideOverlay view-mismatch check reuses normalizeGuideView for all alias pairs
    const equivalentPairs: Array<[string, string]> = [
      ['cockpit', 'home'],
      ['documents', 'document-center'],
      ['tools', 'business-tools'],
      ['cost-accounting', 'bom'],
      ['settings', 'company-settings'],
    ];
    for (const [a, b] of equivalentPairs) {
      expect(isStepViewMismatched(a, b, normalizeGuideView), `${a} vs ${b}`).toBe(false);
      expect(isStepViewMismatched(b, a, normalizeGuideView), `${b} vs ${a}`).toBe(false);
    }
    expect(isStepViewMismatched('documents', 'document-center:letterhead', normalizeGuideView)).toBe(false);
    expect(isStepViewMismatched('documents', 'orders', normalizeGuideView)).toBe(true);
  });

  it('W179: guards GUIDE_VIEW_LABELS and PAGE_GUIDE_PRESETS lookups against Object.prototype keys', () => {
    const sampleTargets: GuideTargetDescriptor[] = [
      { key: 'custom.action', label: '操作', kind: 'button', disabled: false, active: false },
    ];
    for (const view of ['constructor', '__proto__', 'toString', 'valueOf', 'hasOwnProperty', 'constructor:foo', 'toString:bar']) {
      expect(resolveGuideSectionLabel(view), `sectionLabel:${view}`).toBe('');
      expect(() => buildLocalPageGuideSteps(view, sampleTargets), `buildLocal:${view}`).not.toThrow();
      expect(buildLocalPageGuideSteps(view, sampleTargets).map(step => step.target), `targets:${view}`).toEqual(['custom.action']);
    }
  });

  it('human-intervention continuity: takeover preserves resumable session & resumeFromTakeover continues with fresh scan; pause detects manual form edits', async () => {
    vi.useFakeTimers();
    try {
      let api: ReturnType<typeof useAiGuide> | null = null;
      const onRequestContinuation = vi.fn(async (ctx: { intent: string; round: number; completedSteps: number; resumedAfterHumanIntervention?: boolean }): Promise<AiGuideStep[]> => {
        expect(ctx.resumedAfterHumanIntervention).toBe(true);
        return [
          { target: 'field:remark', title: '填备注', tip: '补充剩余字段', action: 'fill', value: '续接完成' },
        ];
      });

      function Capture() {
        api = useAiGuide();
        return React.createElement(
          'div',
          { className: 'mist-root' },
          React.createElement('input', { name: 'customer', 'data-ai-guide': 'field:customer', 'aria-label': '客户名', defaultValue: '' }),
          React.createElement('input', { name: 'remark', 'data-ai-guide': 'field:remark', 'aria-label': '备注', defaultValue: '' }),
        );
      }

      const host = render(
        React.createElement(
          AiGuideProvider,
          {
            currentView: 'orders',
            renderOverlay: false,
            agentStepDelayMs: 100,
            continuationSettleMs: 0,
            onRequestContinuation,
          },
          React.createElement(Capture),
        ),
      );
      const customerInput = host.querySelector<HTMLInputElement>('input[name="customer"]')!;
      const remarkInput = host.querySelector<HTMLInputElement>('input[name="remark"]')!;
      setBox(customerInput, 180, 32, 40, 40);
      setBox(remarkInput, 180, 32, 40, 100);

      // 1. 接管后保留 resumableTakeover -> 人工编辑客户名 -> 调用 resumeFromTakeover 无缝续接不覆盖人工输入
      await act(async () => {
        api!.startGuide(
          [
            { target: 'field:customer', title: '填客户', tip: '填客户', action: 'fill', value: '旧客户' },
            { target: 'field:remark', title: '填备注', tip: '填备注', action: 'fill', value: '旧备注' },
          ],
          { intent: '帮我新建订单' },
        );
      });
      await act(async () => {
        api!.takeoverGuide();
      });
      expect(api!.agentStatus).toBe('taken_over');
      expect(api!.activeGuide).toBeNull();
      expect(api!.resumableTakeover).toMatchObject({ intent: '帮我新建订单' });

      // 人工修改字段
      customerInput.value = '人工修正客户';

      await act(async () => {
        expect(api!.resumeFromTakeover()).toBe(true);
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(250);
      });
      expect(onRequestContinuation).toHaveBeenCalledTimes(1);
      expect(onRequestContinuation).toHaveBeenCalledWith(expect.objectContaining({
        intent: '帮我新建订单',
        resumedAfterHumanIntervention: true,
      }));
      expect(customerInput.value).toBe('人工修正客户');
      expect(remarkInput.value).toBe('续接完成');
      expect(api!.resumableTakeover).toBeNull();

      // 2. 暂停期间人工改动表单 -> resumeGuide 自动重扫续接；未改动则直接继续旧步骤
      onRequestContinuation.mockClear();
      remarkInput.value = '';
      await act(async () => {
        api!.startGuide(
          [
            { target: 'field:customer', title: '填客户', tip: '填客户', action: 'fill', value: '自动客户' },
            { target: 'field:remark', title: '填备注', tip: '填备注', action: 'fill', value: '旧计划备注' },
          ],
          { intent: '继续补录订单' },
        );
      });
      await act(async () => {
        api!.pauseGuide();
      });
      expect(api!.agentStatus).toBe('paused');
      customerInput.value = '暂停时人工改过';
      await act(async () => {
        api!.resumeGuide();
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(250);
      });
      expect(onRequestContinuation).toHaveBeenCalledTimes(1);
      expect(customerInput.value).toBe('暂停时人工改过');
      expect(remarkInput.value).toBe('续接完成');
    } finally {
      vi.useRealTimers();
    }
  });

  it('keeps collapsed desktop sidebar nav.* items (zero-height closed group) and reserves tail slots under busy canvas pages', () => {
    const root = document.createElement('div');
    root.className = 'mist-root';
    document.body.append(root);

    const side = document.createElement('aside');
    side.className = 'mist-side';
    side.style.display = 'flex';
    setBox(side, 240, 800);

    const closedGroup = document.createElement('div');
    closedGroup.className = 'mist-nav-group';
    closedGroup.dataset.closed = 'true';
    const navPricing = document.createElement('button');
    navPricing.dataset.aiGuide = 'nav.pricing';
    navPricing.dataset.aiGuideLabel = '定价与利润';
    navPricing.textContent = '定价与利润';
    // 真实浏览器下折叠分组的 grid-template-rows: 0fr 会让内部按钮高度为 0
    setBox(navPricing, 0, 0);
    closedGroup.append(navPricing);

    const navProducts = document.createElement('button');
    navProducts.dataset.aiGuide = 'nav.products';
    navProducts.dataset.aiGuideLabel = '数字档案';
    navProducts.textContent = '数字档案';
    setBox(navProducts, 180, 36);
    side.append(navProducts, closedGroup);

    const canvas = document.createElement('main');
    canvas.className = 'mist-canvas';
    for (let i = 0; i < 85; i++) {
      const inp = document.createElement('input');
      inp.name = `busyField${i}`;
      inp.setAttribute('aria-label', `业务字段 ${i}`);
      setBox(inp, 180, 34);
      canvas.append(inp);
    }
    root.append(side, canvas);

    const targets = scanVisibleGuideTargets(root);
    const keys = targets.map(t => t.key);
    expect(targets.length).toBeLessThanOrEqual(MAX_GUIDE_TARGETS);
    expect(keys).toContain('nav.products');
    expect(keys).toContain('nav.pricing');
    expect(keys.indexOf('nav.products')).toBeGreaterThan(keys.indexOf('field:busyField0'));
  });

  it('settles awaiting_user_input continuation cleanly without error bar, fires onAgentSettled, and uses co-pilot header on confirm_gate while preserving teaching mode header', async () => {
    vi.useFakeTimers();
    try {
      const host = document.createElement('div');
      const domRoot = document.createElement('div');
      domRoot.className = 'mist-root';
      document.body.append(domRoot, host);
      const openBtn = document.createElement('button');
      openBtn.dataset.aiGuide = 'products.create';
      openBtn.textContent = '新建数字档案';
      setBox(openBtn, 120, 36);
      const saveBtn = document.createElement('button');
      saveBtn.dataset.aiGuide = 'products.save';
      saveBtn.textContent = '保存';
      setBox(saveBtn, 100, 36);
      domRoot.append(openBtn, saveBtn);

      const settledEvents: Array<{ kind: string; assistantMessage?: string; confirmTargetLabel?: string }> = [];
      let api: ReturnType<typeof useAiGuide> | null = null;
      function Harness() {
        api = useAiGuide();
        return null;
      }

      const root = createRoot(host);
      await act(async () => {
        root.render(
          React.createElement(
            AiGuideProvider,
            {
              scopeKey: 's1',
              currentView: 'products',
              agentStepDelayMs: 20,
              continuationSettleMs: 10,
              onRequestContinuation: async () => ({
                kind: 'awaiting_user_input',
                message: '已打开新建数字档案，请告诉我品名和规格',
              }),
              onAgentSettled: event => settledEvents.push(event),
            },
            React.createElement(Harness),
          ),
        );
      });

      // 1) 开窗续接返回 awaiting_user_input -> 平滑结束，不弹红色报错栏，触发 onAgentSettled
      await act(async () => {
        api!.startGuide(
          [{ target: 'products.create', title: '打开新建数字档案', tip: '点开表单', action: 'click', continueAfterMount: true }],
          { intent: '我想新建一个数字档案' },
        );
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(200);
      });
      expect(api!.agentStatus).toBe('completed');
      expect(document.body.querySelector('.mist-ui-agent-bar[data-agent-status="error"]')).toBeNull();
      expect(settledEvents.some(e => e.kind === 'awaiting_user_input' && e.assistantMessage?.includes('品名和规格'))).toBe(true);

      // 2) confirm_gate 模式下头部显示「小竹协同 · 待你确认」，且 waiting_confirm 严格只触发一次（无双倍播报）；教学模式 (!agentMode) 显示「小竹引导 · 第 1 / 2 步」
      const confirmCountBefore = settledEvents.filter(e => e.kind === 'waiting_confirm').length;
      await act(async () => {
        api!.startGuide(
          [{ target: 'products.save', title: '核对并保存', tip: '确认无误后点击保存', action: 'confirm_gate', requiresConfirm: true }],
          { intent: '保存档案', origin: 'voice' },
        );
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(80);
      });
      expect(document.body.querySelector('.mist-guide-card')?.textContent).toContain('小竹协同 · 待你确认');
      const confirmEvents = settledEvents.slice(confirmCountBefore).filter(e => e.kind === 'waiting_confirm');
      expect(confirmEvents).toHaveLength(1);
      expect(confirmEvents[0]).toMatchObject({ kind: 'waiting_confirm', confirmTargetLabel: '核对并保存', origin: 'voice' });

      await act(async () => {
        api!.startGuide([
          { target: 'products.create', title: '第一步教学', tip: '点这里新建' },
          { target: 'products.save', title: '第二步教学', tip: '填完点保存' },
        ]);
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(80);
      });
      expect(document.body.querySelector('.mist-guide-card')?.textContent).toContain('小竹引导 · 第 1 / 2 步');
      expect(document.body.querySelector('.mist-guide-card')?.getAttribute('aria-label')).toBe('小竹引导');

      await act(async () => root.unmount());
      host.remove();
      domRoot.remove();
    } finally {
      vi.useRealTimers();
    }
  });

  it('scans modal cancel/close, unsaved guard stay/discard, BackLink, wizard prev/next, and secondary action buttons for full human-parity operation', () => {
    const root = document.createElement('div');
    root.className = 'mist-root';
    const canvas = document.createElement('main');
    canvas.className = 'mist-canvas';

    const backBtn = document.createElement('button');
    backBtn.type = 'button';
    backBtn.className = 'mist-back';
    backBtn.dataset.aiGuide = 'editor.back';
    backBtn.textContent = '返回列表';
    setBox(backBtn, 100, 32);

    const prevBtn = document.createElement('button');
    prevBtn.type = 'button';
    prevBtn.textContent = '上一步';
    setBox(prevBtn, 88, 34);

    const cancelBtn = document.createElement('button');
    cancelBtn.type = 'button';
    cancelBtn.textContent = '取消';
    setBox(cancelBtn, 72, 34);

    const editBtn = document.createElement('button');
    editBtn.type = 'button';
    editBtn.textContent = '编辑';
    setBox(editBtn, 72, 34);

    canvas.append(backBtn, prevBtn, cancelBtn, editBtn);
    root.append(canvas);
    document.body.append(root);

    const canvasTargets = scanVisibleGuideTargets(root);
    const canvasLabels = canvasTargets.map(t => t.label);
    expect(canvasLabels).toContain('返回列表');
    expect(canvasLabels).toContain('上一步');
    expect(canvasLabels).toContain('取消');
    expect(canvasLabels).toContain('编辑');

    // 打开未保存弹窗时，优先扫到 unsaved.stay 与 unsaved.discard（inModal: true）
    const dlg = document.createElement('div');
    dlg.setAttribute('role', 'dialog');
    dlg.setAttribute('aria-modal', 'true');
    setBox(dlg, 320, 160);
    const stayBtn = document.createElement('button');
    stayBtn.type = 'button';
    stayBtn.dataset.aiGuide = 'unsaved.stay';
    stayBtn.textContent = '继续编辑';
    setBox(stayBtn, 96, 34);
    const discardBtn = document.createElement('button');
    discardBtn.type = 'button';
    discardBtn.dataset.aiGuide = 'unsaved.discard';
    discardBtn.textContent = '放弃更改离开';
    setBox(discardBtn, 110, 34);
    dlg.append(stayBtn, discardBtn);
    root.append(dlg);

    const modalTargets = scanVisibleGuideTargets(root);
    expect(modalTargets.find(t => t.key === 'unsaved.stay')).toMatchObject({ label: '继续编辑', inModal: true });
    expect(modalTargets.find(t => t.key === 'unsaved.discard')).toMatchObject({ label: '放弃更改离开', inModal: true });
    root.remove();
  });

  it('Track B P0-2/P0-3/P0-4/P2-2: excludes .mist-preset-chip, deduplicates wrapper controls & inherits Dropdown/Button metadata, tiers form controls ahead of actions/cards, reduces wizard nav reservation, and prioritizes 60-option Dropdown/Autocomplete lists by intentHint', () => {
    const manyCustomers = Array.from({ length: 50 }, (_, idx) => ({
      value: `cust-${idx + 1}`,
      label: idx === 34 ? '北极星纺织贸易' : `模拟客户 ${idx + 1}`,
    }));

    function ComplexWizardProbe() {
      const [status, setStatus] = React.useState('draft');
      const [cust, setCust] = React.useState('cust-1');
      return React.createElement(
        MistRoot,
        null,
        React.createElement(
          'aside',
          { className: 'mist-side', style: { display: 'flex' } },
          ...Array.from({ length: 24 }, (_, idx) =>
            React.createElement('button', { key: idx, type: 'button', 'data-ai-guide': `nav.mod${idx}` }, `模块${idx}`),
          ),
        ),
        React.createElement(
          'main',
          { className: 'mist-canvas' },
          React.createElement(
            'div',
            { className: 'mist-toolbar' },
            React.createElement(
              'span',
              { 'data-ai-guide': 'orders.status-filter', 'data-ai-guide-label': '按状态筛选' },
              React.createElement(Dropdown, {
                label: '状态',
                value: status,
                onChange: setStatus,
                options: [
                  { value: 'draft', label: '草稿' },
                  { value: 'approved', label: '已批准' },
                ],
              }),
            ),
            React.createElement(
              'span',
              { 'data-ai-guide': 'orders.customer-filter', 'data-ai-guide-label': '客户筛选' },
              React.createElement(Dropdown, {
                label: '客户',
                value: cust,
                onChange: setCust,
                options: manyCustomers,
              }),
            ),
            React.createElement(
              'span',
              { 'data-ai-guide': 'invoices.import', 'data-ai-guide-label': '导入期初应收' },
              React.createElement('button', { type: 'button', disabled: true, title: '正在加载台账' }, '导入期初应收'),
            ),
          ),
          React.createElement(
            'div',
            { className: 'mist-wizard' },
            React.createElement(
              'nav',
              { className: 'mist-vsteps' },
              React.createElement('button', { type: 'button', 'aria-current': 'step' }, '基本信息'),
              React.createElement('button', { type: 'button' }, '规格明细'),
            ),
            // 30 个预设尺码 chip 不得挤占表单字段配额
            ...Array.from({ length: 30 }, (_, idx) =>
              React.createElement('button', { key: `preset-${idx}`, type: 'button', className: 'mist-preset-chip' }, `尺码P${idx}`),
            ),
            // 42 个真实表单字段
            ...Array.from({ length: 42 }, (_, idx) =>
              React.createElement('input', {
                key: `f-${idx}`,
                type: 'text',
                name: `wizardField${idx}`,
                'aria-label': `向导字段 ${idx}`,
                defaultValue: '',
              }),
            ),
            React.createElement(
              'div',
              { className: 'mist-form-footer' },
              React.createElement('button', { type: 'button', 'data-variant': 'white' }, '暂存草稿'),
              React.createElement('button', { type: 'button', 'data-variant': 'primary' }, '创建开发案'),
            ),
          ),
        ),
      );
    }

    const host = render(React.createElement(ComplexWizardProbe));
    const root = host.querySelector<HTMLElement>('.mist-root')!;
    for (const el of Array.from(root.querySelectorAll<HTMLElement>('.mist-side, .mist-wizard, span, button, input'))) {
      setBox(el, 160, 36);
    }

    const targets = scanVisibleGuideTargets(root, '帮我筛选北极星纺织贸易');
    const keys = targets.map(t => t.key);

    // 1. P0-3: .mist-preset-chip 完全不进入扫描结果
    expect(targets.some(t => t.label.startsWith('尺码P'))).toBe(false);

    // 2. P0-2: Dropdown wrapper 识别为 kind='input'、继承 currentValue/options 且内部 button 不被重复扫成 field:状态
    const statusFilter = targets.find(t => t.key === 'orders.status-filter');
    expect(statusFilter).toMatchObject({ kind: 'input', currentValue: '草稿', options: ['草稿', '已批准'] });
    expect(keys.filter(k => k === 'field:状态')).toHaveLength(0);

    // 3. P0-2: Button wrapper 继承内部按钮 disabled + disabledReason 且内部按钮不被重复扫
    const importWrap = targets.find(t => t.key === 'invoices.import');
    expect(importWrap).toMatchObject({ kind: 'button', disabled: true, disabledReason: '正在加载台账' });
    expect(keys.filter(k => k === 'field:导入期初应收')).toHaveLength(0);

    // 4. P2-2: 超过 12 项（50 项）的 Dropdown 经 serializeAiGuideOptions(60) + selectPrioritizedOptions(intentHint) 将第 35 项置顶
    const custFilter = targets.find(t => t.key === 'orders.customer-filter');
    expect(custFilter?.options?.[0]).toBe('北极星纺织贸易');
    expect(custFilter?.options).toHaveLength(12);

    // 5. P0-3/P0-4: .mist-wizard 压低 nav 保留配额，全部 42 个表单字段（含底部 wizardField41）全部保留，且真实 .mist-vsteps > button 与 .mist-form-footer 按钮均被扫到
    expect(keys).toContain('field:wizardfield0');
    expect(keys).toContain('field:wizardfield41');
    expect(keys).toContain('field:基本信息');
    expect(keys).toContain('field:暂存草稿');
    expect(keys).toContain('field:创建开发案');
    // 尾部用剩余预算补齐 nav.*（全页表单上限为 MAX_FORM_GUIDE_TARGETS=96）
    expect(targets.length).toBeLessThanOrEqual(MAX_FORM_GUIDE_TARGETS);
    expect(keys.filter(k => k.startsWith('nav.')).length).toBeGreaterThanOrEqual(10);
  });

  it('Track B P0-6 & P0-7: preserves repeated click steps & 4000-char fill, restores origin/allowAutoDiscardUnsaved on resumeFromTakeover, and re-scans on human edit during paused continuation (including switch/signature/file)', async () => {
    vi.useFakeTimers();
    try {
      let api: ReturnType<typeof useAiGuide> | null = null;
      const settled: Array<{ kind: string; origin: string }> = [];
      let resolveFirstCont: ((steps: AiGuideStep[]) => void) | null = null;
      const onRequestContinuation = vi.fn(async (ctx: AiGuideContinuationContext): Promise<AiGuideStep[]> => {
        if (onRequestContinuation.mock.calls.length === 1) {
          return await new Promise<AiGuideStep[]>(resolve => {
            resolveFirstCont = resolve;
          });
        }
        expect(ctx.resumedAfterHumanIntervention).toBe(true);
        return [{ target: 'field:note', title: '补填备注', tip: '补充说明', action: 'fill', value: '最新续接值' }];
      });

      function Probe() {
        api = useAiGuide();
        return React.createElement(
          'div',
          { className: 'mist-root' },
          React.createElement('button', { type: 'button', 'data-ai-guide': 'order-create.add-line' }, '添加一行'),
          React.createElement('textarea', { name: 'body', 'data-ai-guide': 'field:body', 'aria-label': '邮件正文', defaultValue: '' }),
          React.createElement('input', { name: 'note', 'data-ai-guide': 'field:note', 'aria-label': '备注', defaultValue: '' }),
          React.createElement('button', { type: 'button', role: 'switch', 'aria-label': '含税开关', 'aria-checked': 'false' }),
          React.createElement('div', { className: 'mist-signature', 'data-inked': 'false' }),
        );
      }

      const host = render(
        React.createElement(
          AiGuideProvider,
          {
            currentView: 'orders/new',
            renderOverlay: false,
            agentStepDelayMs: 20,
            continuationSettleMs: 0,
            onRequestContinuation,
            onAgentSettled: e => settled.push({ kind: e.kind, origin: e.origin }),
          },
          React.createElement(Probe),
        ),
      );
      for (const el of Array.from(host.querySelectorAll<HTMLElement>('button, textarea, input'))) {
        setBox(el, 160, 36);
      }

      // 1. P0-6: 连续两次无参 click（添加一行）不被去重吞掉，且 1200 字 fill 正文完整保留
      const longBody = '正文段落'.repeat(300);
      await act(async () => {
        api!.startGuide([
          { target: 'order-create.add-line', title: '添加第1行', tip: '新增明细', action: 'click' },
          { target: 'order-create.add-line', title: '添加第2行', tip: '再新增明细', action: 'click' },
          { target: 'field:body', title: '填写正文', tip: '写入邮件正文', action: 'fill', value: longBody },
        ]);
      });
      expect(api!.activeGuide?.steps).toHaveLength(3);
      expect(api!.activeGuide?.steps[2]?.value?.length).toBe(1200);
      await act(async () => {
        api!.stopGuide();
      });

      // 2. P0-7a: takeoverGuide 保存 origin='voice' 与 allowAutoDiscardUnsaved=true，resumeFromTakeover 完整恢复
      await act(async () => {
        api!.startGuide(
          [{ target: 'order-create.add-line', title: '打开', tip: '点开', action: 'click', continueAfterMount: true }],
          { intent: '语音建单', origin: 'voice', allowAutoDiscardUnsaved: true },
        );
      });
      await act(async () => {
        api!.takeoverGuide();
      });
      expect(api!.resumableTakeover).toMatchObject({
        intent: '语音建单',
        origin: 'voice',
        allowAutoDiscardUnsaved: true,
      });

      // 3. P0-7b: 续接等待中暂停 -> 人工切换 role="switch" / 签字 data-inked -> resumeGuide 取消旧续接并重新发起新续接，绝不执行过期计划覆盖人工修改
      settled.length = 0;
      await act(async () => {
        expect(api!.resumeFromTakeover()).toBe(true);
      });
      expect(onRequestContinuation).toHaveBeenCalledTimes(1);

      await act(async () => {
        api!.pauseGuide();
      });
      // 旧的在途请求返回过期的覆盖计划，但此时处于暂停态
      resolveFirstCont?.([{ target: 'field:note', title: '过期计划', tip: '不应执行', action: 'fill', value: '过期覆盖值' }]);
      await act(async () => {
        await Promise.resolve();
      });

      // 人工切换开关并手写签名（非原生 input）
      const sw = host.querySelector<HTMLElement>('[role="switch"]')!;
      sw.setAttribute('aria-checked', 'true');
      const sig = host.querySelector<HTMLElement>('.mist-signature')!;
      sig.setAttribute('data-inked', 'true');

      await act(async () => {
        api!.resumeGuide();
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(200);
      });

      expect(onRequestContinuation).toHaveBeenCalledTimes(2);
      const noteInput = host.querySelector<HTMLInputElement>('input[name="note"]')!;
      expect(noteInput.value).toBe('最新续接值');
      // 恢复后 onAgentSettled 保留了最初的 origin='voice'
      expect(settled.some(e => e.kind === 'completed' && e.origin === 'voice')).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it('W2-B P0-3 & P0-4 & LIVE-2: raises full-page form/modal quota to 96, reserves footer buttons on 95-field forms, keeps tagged .mist-preset-chip, discovers expanded add-row & radiogroup (ChoiceCards) controls', () => {
    function DenseComplexFormProbe({ fieldCount }: { fieldCount: number }) {
      const [reqType, setReqType] = React.useState('');
      return React.createElement(
        'div',
        { className: 'mist-root' },
        React.createElement(
          'div',
          { className: 'mist-canvas' },
          React.createElement(
            'div',
            { className: 'mist-card', 'data-ai-guide-form': 'true' },
            // ChoiceCards radiogroup wrapped in data-ai-guide just like DevCreatePage (LIVE-2)
            React.createElement(
              Field,
              { group: true, label: '客户要求类型', required: true },
              React.createElement(
                'div',
                { 'data-ai-guide': 'dev-create.request-type', 'data-ai-guide-label': '客户要求类型' },
                React.createElement(ChoiceCards, {
                  ariaLabel: '客户要求类型',
                  value: reqType,
                  onChange: setReqType,
                  options: [
                    { value: 'MATCH_SAMPLE', title: '来样仿制', description: '按原样复刻' },
                    { value: 'CUSTOM_SPEC', title: '按规格开发', description: '按克重/成分' },
                  ],
                }),
              ),
            ),
            // Untagged preset chip (must still be skipped) vs explicitly tagged preset chip (must be kept!)
            React.createElement('button', { type: 'button', className: 'mist-preset-chip' }, 'XS'),
            React.createElement('button', { type: 'button', className: 'mist-preset-chip', 'data-ai-guide': 'composition.toggle-builder' }, '逐项配比'),
            // Expanded DYNAMIC_ADD_ROW_BUTTON_RE buttons
            React.createElement('button', { type: 'button' }, '增加来源条目'),
            React.createElement('button', { type: 'button' }, '添加纤维'),
            React.createElement('button', { type: 'button' }, '补齐余下'),
            React.createElement('button', { type: 'button' }, '添加工序'),
            React.createElement('button', { type: 'button' }, '添加特殊加工'),
            React.createElement('button', { type: 'button' }, '添加一卷'),
            React.createElement('button', { type: 'button' }, '分色分码'),
            React.createElement('button', { type: 'button' }, '抄送'),
            React.createElement('button', { type: 'button' }, '按标准参数填入'),
            React.createElement('button', { type: 'button' }, '同步到数量'),
            // Configurable form inputs to verify both quota overflow footer reservation and add-row discoverability
            ...Array.from({ length: fieldCount }, (_, i) =>
              React.createElement('input', {
                key: i,
                name: `dense_field_${i}`,
                'aria-label': `密集字段${i}`,
                defaultValue: '',
              }),
            ),
            React.createElement(
              'div',
              { className: 'mist-form-footer' },
              React.createElement('button', { type: 'button' }, '取消'),
              React.createElement('button', { type: 'button' }, '上一步'),
              React.createElement('button', { type: 'button', 'data-variant': 'primary', 'data-ai-guide': 'dense-form.submit' }, '确认提交'),
            ),
          ),
        ),
      );
    }

    // A) 95-field overflow form: full-page quota is 96 (>64) and footer buttons are NEVER truncated
    const denseHost = render(React.createElement(DenseComplexFormProbe, { fieldCount: 95 }));
    const denseRoot = denseHost.querySelector<HTMLElement>('.mist-root')!;
    for (const el of Array.from(denseRoot.querySelectorAll<HTMLElement>('div, label, button, input'))) {
      setBox(el, 160, 34);
    }
    const denseTargets = scanVisibleGuideTargets(denseRoot);
    const denseKeys = denseTargets.map(t => t.key);

    expect(denseTargets.length).toBeGreaterThan(MAX_GUIDE_TARGETS);
    expect(denseTargets.length).toBeLessThanOrEqual(MAX_FORM_GUIDE_TARGETS);
    expect(denseKeys).toContain('dense-form.submit');
    expect(denseKeys).toContain('field:取消');
    expect(denseKeys).toContain('field:上一步');
    expect(denseKeys).toContain('composition.toggle-builder');
    expect(denseTargets.some(t => t.label === 'XS')).toBe(false);

    // B) ChoiceCards [role="radiogroup"] metadata + expanded DYNAMIC_ADD_ROW_BUTTON_RE buttons
    const normalHost = render(React.createElement(DenseComplexFormProbe, { fieldCount: 10 }));
    const normalRoot = normalHost.querySelector<HTMLElement>('.mist-root')!;
    for (const el of Array.from(normalRoot.querySelectorAll<HTMLElement>('div, label, button, input'))) {
      setBox(el, 160, 34);
    }
    const normalTargets = scanVisibleGuideTargets(normalRoot);
    const normalKeys = normalTargets.map(t => t.key);

    const reqTarget = normalTargets.find(t => t.key === 'dev-create.request-type');
    expect(reqTarget).toMatchObject({
      kind: 'input',
      required: true,
      options: ['来样仿制', '按规格开发'],
    });
    for (const btnLabel of ['增加来源条目', '添加纤维', '补齐余下', '添加工序', '添加特殊加工', '添加一卷', '分色分码', '抄送', '按标准参数填入', '同步到数量']) {
      expect(normalKeys).toContain(`field:${btnLabel}`);
    }
  });

  it('W2-B LIVE-1 & LIVE-2: rescues misclassified confirm_gate on benign openers while preserving continueAfterMount, and halts blind Next retries when validation errors are visible', async () => {
    vi.useFakeTimers();
    try {
      let api: ReturnType<typeof useAiGuide> | null = null;
      const settled: Array<{ kind: string; assistantMessage?: string }> = [];
      const seenValidationErrors: Array<string[] | undefined> = [];
      let clickedOpener = false;

      const onRequestContinuation = vi.fn(async (ctx: AiGuideContinuationContext): Promise<AiGuideStep[]> => {
        seenValidationErrors.push(ctx.validationErrors);
        // Simulate LLM blindly trying to click "下一步" again without fixing validation error
        return [
          { target: 'dev-create.next', title: '点击下一步', tip: '继续', action: 'click', continueAfterMount: true },
        ];
      });

      function LiveProbe() {
        api = useAiGuide();
        const [opened, setOpened] = React.useState(false);
        return React.createElement(
          'div',
          { className: 'mist-root' },
          React.createElement(
            'div',
            { className: 'mist-canvas' },
            !opened
              ? React.createElement(
                  'button',
                  {
                    type: 'button',
                    'data-ai-guide': 'cockpit.new-dev',
                    onClick: () => {
                      clickedOpener = true;
                      setOpened(true);
                    },
                  },
                  '+ 新建开发案',
                )
              : React.createElement(
                  'div',
                  { className: 'mist-wizard' },
                  React.createElement('div', { role: 'alert', className: 'mist-banner', 'data-tone': 'bad' }, '请选择客户要求类型'),
                  React.createElement('button', { type: 'button', 'data-ai-guide': 'dev-create.next' }, '下一步'),
                ),
          ),
        );
      }

      const host = render(
        React.createElement(
          AiGuideProvider,
          {
            currentView: 'home',
            renderOverlay: false,
            agentStepDelayMs: 0,
            continuationSettleMs: 0,
            onRequestContinuation,
            onAgentSettled: e => settled.push({ kind: e.kind, assistantMessage: e.assistantMessage }),
          },
          React.createElement(LiveProbe),
        ),
      );
      for (const el of Array.from(host.querySelectorAll<HTMLElement>('button, div'))) {
        setBox(el, 160, 36);
      }

      // 1. LIVE-1: LLM mistakenly emitted confirm_gate on cockpit.new-dev -> sanitized to click AND preserves continueAfterMount
      await act(async () => {
        api!.startGuide([
          { target: 'cockpit.new-dev', title: '新建开发案', tip: '打开开发向导', action: 'confirm_gate', requiresConfirm: true, continueAfterMount: true },
        ]);
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(120);
      });
      // Give newly mounted wizard elements bounding boxes if needed and advance timers for continuation
      for (const el of Array.from(host.querySelectorAll<HTMLElement>('button, div'))) {
        setBox(el, 160, 36);
      }
      await act(async () => {
        await vi.advanceTimersByTimeAsync(120);
      });

      expect(clickedOpener).toBe(true);
      expect(onRequestContinuation).toHaveBeenCalledTimes(1);
      // 2. LIVE-2: validationErrors passed into continuation context AND blind "下一步" retry blocked -> settled as awaiting_user_input
      expect(seenValidationErrors[0]).toEqual(['请选择客户要求类型']);
      expect(settled.some(e => e.kind === 'awaiting_user_input' && (e.assistantMessage ?? '').includes('请选择客户要求类型'))).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it('W3-B: forwards explicit data-ai-sensitive in scanVisibleGuideTargets, emits silent takeover event, and supports resumeFromTakeover originOverride + extraInstruction', async () => {
    vi.useFakeTimers();
    try {
      let api: ReturnType<typeof useAiGuide> | null = null;
      const seenContexts: Array<{ intent: string; resumedAfterHumanIntervention?: boolean }> = [];
      const settledOrigins: Array<string | undefined> = [];
      const takeoverEvents: Array<{ summary?: string; speak?: boolean }> = [];
      const onUiResult = (ev: Event) => {
        takeoverEvents.push((ev as CustomEvent<{ summary?: string; speak?: boolean }>).detail);
      };
      window.addEventListener('mist:xiaozhu-ui-result', onUiResult);

      function Harness() {
        api = useAiGuide();
        return React.createElement(
          'div',
          { className: 'mist-root' },
          React.createElement(
            'div',
            { className: 'mist-canvas' },
            React.createElement('button', { type: 'button', 'data-ai-guide': 'settings.logout', 'data-ai-sensitive': 'true' }, '退出登录'),
            React.createElement('button', { type: 'button', 'data-ai-guide': 'finance.register-receipt', 'data-ai-sensitive': 'false' }, '登记收款'),
            React.createElement('input', { type: 'text', 'data-ai-guide': 'field:qty', 'aria-label': '数量' }),
          ),
        );
      }

      const host = render(
        React.createElement(
          AiGuideProvider,
          {
            currentView: 'orders/new',
            renderOverlay: false,
            agentStepDelayMs: 500,
            continuationSettleMs: 0,
            onRequestContinuation: async ctx => {
              seenContexts.push({ intent: ctx.intent, resumedAfterHumanIntervention: ctx.resumedAfterHumanIntervention });
              return [];
            },
            onAgentSettled: e => {
              settledOrigins.push(e.origin);
            },
          },
          React.createElement(Harness),
        ),
      );
      for (const el of Array.from(host.querySelectorAll<HTMLElement>('button, input'))) {
        setBox(el, 140, 34);
      }

      // 1) scanVisibleGuideTargets includes sensitive: true / false
      const scanned = scanVisibleGuideTargets(host);
      expect(scanned.find(t => t.key === 'settings.logout')?.sensitive).toBe(true);
      expect(scanned.find(t => t.key === 'finance.register-receipt')?.sensitive).toBe(false);
      expect(scanned.find(t => t.key === 'field:qty')?.sensitive).toBeUndefined();

      // 2) Start an agent run, then takeover -> dispatches silent mist:xiaozhu-ui-result (speak: false)
      await act(async () => {
        api!.startGuide(
          [{ target: 'field:qty', title: '填数量', tip: '填入 100', action: 'fill', value: '100' }],
          { intent: '帮我新建订单', origin: 'drawer' },
        );
      });
      act(() => {
        api!.takeoverGuide();
      });
      expect(api!.resumableTakeover).not.toBeNull();
      expect(takeoverEvents.some(e => Boolean(e.summary?.includes('人工接管')) && e.speak === false)).toBe(true);

      // 3) Resume with voice originOverride + extraInstruction
      await act(async () => {
        const ok = api!.resumeFromTakeover({
          originOverride: 'voice',
          extraInstruction: '我把数量改好了，你继续填后面的',
        });
        expect(ok).toBe(true);
        await vi.advanceTimersByTimeAsync(120);
      });
      expect(seenContexts.length).toBeGreaterThanOrEqual(1);
      expect(seenContexts[0].resumedAfterHumanIntervention).toBe(true);
      expect(seenContexts[0].intent).toContain('帮我新建订单');
      expect(seenContexts[0].intent).toContain('我把数量改好了，你继续填后面的');
      expect(settledOrigins).toContain('voice');
      window.removeEventListener('mist:xiaozhu-ui-result', onUiResult);
    } finally {
      vi.useRealTimers();
    }
  });

  it('W5-B: provides deterministic presets for company-settings:jobs, company-settings:approvals, customs:rebate, customs:lc, and emails AI review', () => {
    expect(resolveGuideSectionLabel('company-settings:jobs')).toBe('岗位与权限');
    expect(resolveGuideSectionLabel('company-settings:approvals')).toBe('审批资格');
    expect(resolveGuideSectionLabel('customs:rebate')).toBe('出口退税');
    expect(resolveGuideSectionLabel('customs:lc')).toBe('信用证管理');

    const jobsSteps = buildLocalPageGuideSteps('company-settings:jobs', [
      { key: 'admin.section.approvals', label: '审批资格', kind: 'tab' },
      { key: 'admin.section.accounts', label: '账号', kind: 'tab' },
    ]);
    expect(jobsSteps.map(s => s.target)).toEqual(['admin.section.approvals', 'admin.section.accounts']);

    const approvalCfgSteps = buildLocalPageGuideSteps('company-settings:approvals', [
      { key: 'admin.section.jobs', label: '岗位与权限', kind: 'tab' },
      { key: 'admin.section.seals', label: '印章', kind: 'tab' },
    ]);
    expect(approvalCfgSteps.map(s => s.target)).toEqual(['admin.section.jobs', 'admin.section.seals']);

    const rebateSteps = buildLocalPageGuideSteps('customs:rebate', [
      { key: 'customs.rebate-file', label: '登记退税申报', kind: 'button' },
      { key: 'customs.tab.lc', label: '信用证', kind: 'tab' },
    ]);
    expect(rebateSteps.map(s => s.target)).toEqual(['customs.rebate-file', 'customs.tab.lc']);

    const lcSteps = buildLocalPageGuideSteps('customs:lc', [
      { key: 'customs.lc-create', label: '登记信用证', kind: 'button' },
      { key: 'customs.tab.rebate', label: '退税', kind: 'tab' },
    ]);
    expect(lcSteps.map(s => s.target)).toEqual(['customs.lc-create', 'customs.tab.rebate']);

    const emailAiSteps = buildLocalPageGuideSteps('emails', [
      { key: 'emails.ai-analyze', label: 'AI 整理', kind: 'button' },
      { key: 'emails.ai-review', label: '复核资料', kind: 'button' },
    ]);
    expect(emailAiSteps.map(s => s.target)).toEqual(['emails.ai-analyze', 'emails.ai-review']);
  });

  it('W6-B P0-1 & P2-3: passes voiceScope/scopeKey in takeoverGuide and notifies voice on executor unsaved-stay exit', async () => {
    const events: Array<{ summary?: string; speak?: boolean; scope?: string }> = [];
    const onUiResult = (ev: Event) => {
      events.push((ev as CustomEvent<{ summary?: string; speak?: boolean; scope?: string }>).detail);
    };
    window.addEventListener('mist:xiaozhu-ui-result', onUiResult);

    let api: ReturnType<typeof useAiGuide> | null = null;
    function Harness() {
      api = useAiGuide();
      return React.createElement(
        'div',
        { className: 'mist-root' },
        React.createElement('input', { type: 'text', 'data-ai-guide': 'field:qty', 'aria-label': '数量' }),
      );
    }

    const dlg = document.createElement('div');
    dlg.setAttribute('role', 'dialog');
    dlg.setAttribute('aria-modal', 'true');
    const h2 = document.createElement('h2');
    h2.textContent = '离开此页面？';
    const stayBtn = document.createElement('button');
    stayBtn.type = 'button';
    stayBtn.dataset.aiGuide = 'unsaved.stay';
    stayBtn.textContent = '继续编辑';
    stayBtn.addEventListener('click', () => { dlg.remove(); });
    const discardBtn = document.createElement('button');
    discardBtn.type = 'button';
    discardBtn.dataset.aiGuide = 'unsaved.discard';
    discardBtn.textContent = '放弃更改离开';
    setBox(dlg, 360, 160, 100, 100);
    setBox(stayBtn, 100, 34, 120, 210);
    setBox(discardBtn, 120, 34, 240, 210);
    dlg.append(h2, stayBtn, discardBtn);

    try {
      const host = render(
        React.createElement(
          AiGuideProvider,
          {
            scopeKey: 'session-a:ws-1',
            voiceScope: 'session-a:ws-1:true',
            currentView: 'orders/new',
            pageLabel: '新建订单',
            renderOverlay: false,
            agentStepDelayMs: 0,
            onNavigate: () => { document.body.append(dlg); },
          },
          React.createElement(Harness),
        ),
      );
      const qtyEl = host.querySelector<HTMLElement>('[data-ai-guide="field:qty"]')!;
      setBox(qtyEl, 140, 34);

      // 1) takeoverGuide passes scope
      await act(async () => {
        api!.startGuide([{ target: 'field:qty', title: '填数量', tip: '填', action: 'confirm_gate', requiresConfirm: true }], { intent: '新建订单' });
        await new Promise(r => setTimeout(r, 20));
      });
      act(() => { api!.takeoverGuide(); });
      expect(events.some(e => e.scope === 'session-a:ws-1:true' && e.summary?.includes('人工接管'))).toBe(true);

      // 2) Executor unsaved-stay exit closes activeGuide and notifies voice with scope
      events.length = 0;
      await act(async () => {
        api!.startGuide([{ target: 'nav.crm', title: '客户管理', tip: '切页', action: 'navigate', value: 'crm' }], { intent: '去客户管理', origin: 'voice' });
        await new Promise(r => setTimeout(r, 30));
      });
      expect(api!.agentStatus).toBe('waiting_confirm');
      await act(async () => {
        stayBtn.click();
        await new Promise(r => setTimeout(r, 30));
      });
      expect(api!.agentStatus).toBe('taken_over');
      expect(api!.activeGuide).toBeNull();
      expect(events.some(e => e.scope === 'session-a:ws-1:true' && e.summary?.includes('已留在当前页继续编辑') && e.speak === true)).toBe(true);
    } finally {
      dlg.remove();
      window.removeEventListener('mist:xiaozhu-ui-result', onUiResult);
    }
  });

  it('W7-B2 P1-10 & P1-9: discovers Slider range inputs & ActionMenu options, and filters split bambook-guide fences in createGuideBlockDeltaFilter', () => {
    // 1) Slider discovery
    const host = render(
      React.createElement(
        MistRoot,
        null,
        React.createElement(
          'div',
          { className: 'mist-canvas' },
          React.createElement(
            Field,
            { label: '良率阈值' },
            React.createElement(Slider, { 'aria-label': '良率阈值', min: 0, max: 100, value: 85, onChange: () => {} }),
          ),
          React.createElement(
            'button',
            {
              type: 'button',
              'aria-haspopup': 'menu',
              'aria-label': '行操作',
              'data-ai-guide': 'orders.row-menu',
              'data-ai-guide-options': JSON.stringify(['查看详情', '复制单号']),
            },
            '更多',
          ),
        ),
      ),
    );
    const slider = host.querySelector<HTMLInputElement>('input[type="range"]')!;
    const menuBtn = host.querySelector<HTMLButtonElement>('button[data-ai-guide="orders.row-menu"]')!;
    setBox(slider, 200, 20, 40, 60);
    setBox(menuBtn, 40, 32, 260, 60);

    const targets = scanVisibleGuideTargets(host);
    const sliderTarget = targets.find(t => t.label === '良率阈值');
    expect(sliderTarget).toMatchObject({ kind: 'input', currentValue: '85' });
    const menuTarget = targets.find(t => t.key === 'orders.row-menu');
    expect(menuTarget).toMatchObject({ kind: 'input', options: ['查看详情', '复制单号'] });

    // 2) createGuideBlockDeltaFilter suppresses split ```bambook-guide fences across chunks
    const emitted: string[] = [];
    const filter = createGuideBlockDeltaFilter(chunk => emitted.push(chunk));
    filter.push('已填好备注');
    filter.push('，接下来');
    filter.push('核对。\n``');
    filter.push('` bambook-');
    filter.push('guide\n[{"target":"orders.save"}]\n```');
    filter.flush();
    expect(emitted.join('')).toBe('已填好备注，接下来核对。');

    // Non-guide trailing backticks flush cleanly
    const plain: string[] = [];
    const plainFilter = createGuideBlockDeltaFilter(chunk => plain.push(chunk));
    plainFilter.push('示例：`code`');
    plainFilter.flush();
    expect(plain.join('')).toBe('示例：`code`');

    // W7-B2 RT P2-5: Unicode case-expansion char (İ) does not skew fence slice, and ```bambook-guide-example stays visible
    const uni: string[] = [];
    const uniFilter = createGuideBlockDeltaFilter(chunk => uni.push(chunk));
    uniFilter.push('İstanbul 正文\n```bambook-guide\n[{"target":"x"}]\n```');
    uniFilter.flush();
    expect(uni.join('')).toBe('İstanbul 正文');

    const ex: string[] = [];
    const exFilter = createGuideBlockDeltaFilter(chunk => ex.push(chunk));
    exFilter.push('示例：\n```bambook-guide');
    exFilter.push('-example\nhello\n```');
    exFilter.flush();
    expect(ex.join('')).toBe('示例：\n```bambook-guide-example\nhello\n```');
  });

  it('scans clickable DataTable rows as kind:link + sensitive:false with compact code+status labels and intent-based row prioritization', () => {
    const host = render(
      React.createElement(
        'div',
        { className: 'mist-root' },
        React.createElement(
          'div',
          { className: 'mist-canvas' },
          ...Array.from({ length: 7 }, (_, i) => {
            const code = `SO-G-26-00${i + 1}`;
            const status = i === 6 ? '草稿' : '已批准';
            return React.createElement(
              'div',
              { key: code, className: 'mist-tr', role: 'row', 'data-clickable': 'true' },
              React.createElement('div', { role: 'cell' }, `${code} 示例客户-${i + 1}`),
              React.createElement('div', { role: 'cell' }, '1,200 件'),
              React.createElement('div', { role: 'cell' }, '101,775.00 USD'),
              React.createElement('div', { role: 'cell' }, React.createElement('span', { className: 'mist-pill' }, status)),
            );
          }),
        ),
      ),
    );
    const root = host.querySelector<HTMLElement>('.mist-root')!;
    for (const row of Array.from(root.querySelectorAll<HTMLElement>('[role="row"]'))) {
      setBox(row, 800, 44, 20, 20);
    }

    const targets = scanVisibleGuideTargets(root, '帮我点进 SO-G-26-007 提交主单审批');
    const row7 = targets.find(t => t.label.includes('SO-G-26-007'));
    expect(row7).toBeDefined();
    expect(row7?.kind).toBe('link');
    expect(row7?.sensitive).toBe(false);
    expect(row7?.label).toContain('草稿');
    expect(resolveGuideElement(row7!.key, root)?.textContent).toContain('SO-G-26-007');
  });
});
