// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MistRoot } from '../../../../components/mist';
import {
  AiGuideProvider,
  MAX_GUIDE_TARGETS,
  buildLocalPageGuideSteps,
  isDisallowedGuideTarget,
  scanVisibleGuideTargets,
  useAiGuide,
  type GuideTargetDescriptor,
} from './aiGuide';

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

  it('caps scanned targets at MAX_GUIDE_TARGETS (40)', () => {
    const root = document.createElement('div');
    root.className = 'mist-root';
    document.body.append(root);
    for (let i = 0; i < 55; i++) {
      const btn = document.createElement('button');
      btn.dataset.aiGuide = `item.btn-${i}`;
      btn.textContent = `按钮 ${i}`;
      setBox(btn, 80, 32);
      root.append(btn);
    }
    const targets = scanVisibleGuideTargets(root);
    expect(targets).toHaveLength(MAX_GUIDE_TARGETS);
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
      { key: 'custom.export', label: '导出报表', kind: 'button' },
      { key: 'custom.filter', label: '按月筛选', kind: 'input' },
    ]);
    expect(steps.map(s => s.target)).toEqual(['custom.export', 'custom.filter']);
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

    // 3. 300ms 后新建订单页完成懒加载挂载锚点 → 自动续接并亮起彩色光晕，浮卡显示最新「已进入「新建订单」· 继续引导」
    act(() => {
      vi.advanceTimersByTime(300);
      root.render(React.createElement(Harness, { scopeKey: 'ws-1:u-1', view: 'orders/new', pageLabel: '新建订单', lazyReady: true }));
    });
    await act(async () => {
      await Promise.resolve();
    });
    expect(api!.activeGuide?.steps[0].target).toBe('order-create.customer');
    expect(container.querySelector<HTMLElement>('.mist-guide-spotlight')?.dataset.aiGuideSpotlight).toBe('order-create.customer');
    expect(container.querySelector('.mist-guide-banner')?.textContent).toContain('已进入「新建订单」· 继续引导');

    // 3.5 切入无锚点页面并超过 2500ms settleTimer 收口释放观察器，随后再切回有锚点页仍可平滑续接
    act(() => root.render(React.createElement(Harness, { scopeKey: 'ws-1:u-1', view: 'notifications', pageLabel: '通知中心', lazyReady: true })));
    act(() => {
      vi.advanceTimersByTime(2600);
    });
    expect(api!.activeGuide).not.toBeNull();
    expect(container.querySelector('.mist-guide-spotlight')).toBeNull();

    act(() => root.render(React.createElement(Harness, { scopeKey: 'ws-1:u-1', view: 'orders', pageLabel: '订单管理', lazyReady: true })));
    await act(async () => {
      await Promise.resolve();
    });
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
});
