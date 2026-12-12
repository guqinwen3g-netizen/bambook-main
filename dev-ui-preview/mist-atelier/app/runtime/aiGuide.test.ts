// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it } from 'vitest';
import { MistRoot } from '../../../../components/mist';
import {
  AiGuideProvider,
  MAX_GUIDE_TARGETS,
  buildLocalPageGuideSteps,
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
  cleanups.splice(0).reverse().forEach(fn => fn());
  document.body.replaceChildren();
});

describe('scanVisibleGuideTargets', () => {
  it('collects only visible targets inside .mist-root, filters hidden/zero-size nodes, and reads disabled metadata', () => {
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

    const tabBtn = document.createElement('button');
    tabBtn.setAttribute('role', 'tab');
    tabBtn.dataset.aiGuide = 'shipments.tab.plans';
    tabBtn.textContent = '出运计划';
    setBox(tabBtn, 90, 34);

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

    root.append(visibleBtn, disabledBtn, tabBtn, displayNone, hiddenAttrWrap, zeroBox, invalidKey, duplicate);

    const targets = scanVisibleGuideTargets(root);
    expect(targets).toEqual([
      { key: 'orders.create', label: '新建订单', kind: 'button' },
      { key: 'shipment-detail.depart', label: '登记离港', kind: 'button', disabled: true, disabledReason: '请先完成报关放行' },
      { key: 'shipments.tab.plans', label: '出运计划', kind: 'tab' },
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
    keys.map(key => ({ key, label: key, kind: 'button' }));

  it('builds deterministic local steps only from currently visible targets across core pages', () => {
    const ordersSteps = buildLocalPageGuideSteps('orders', sampleTargets(['orders.create', 'orders.bulk-import']));
    expect(ordersSteps.map(s => s.target)).toEqual(['orders.create', 'orders.bulk-import']);
    expect(ordersSteps.every(s => s.title.length <= 14 && s.tip.length <= 36)).toBe(true);

    // 权限裁剪后只显示部分按钮时，不泄露无权限按钮
    const pricingSteps = buildLocalPageGuideSteps('pricing', [
      { key: 'pricing.tab.fabric-cost', label: '面料工艺核价', kind: 'tab' },
      { key: 'pricing.save', label: '保存定价', kind: 'button', disabled: true, disabledReason: '请先完成必填试算项' },
    ]);
    expect(pricingSteps.map(s => s.target)).toEqual(['pricing.tab.fabric-cost', 'pricing.save']);
    expect(pricingSteps[1].tip).toBe('请先完成必填试算项');

    const homeSteps = buildLocalPageGuideSteps('cockpit', sampleTargets(['home.focus', 'home.approvals', 'home.ask']));
    expect(homeSteps.map(s => s.target)).toEqual(['home.focus', 'home.approvals', 'home.ask']);

    const orderCreateSteps = buildLocalPageGuideSteps('orders/new', sampleTargets(['order-create.steps', 'order-create.customer', 'order-create.next']));
    expect(orderCreateSteps.map(s => s.target)).toEqual(['order-create.steps', 'order-create.customer', 'order-create.next']);

    const orderDetailSteps = buildLocalPageGuideSteps('orders/detail', sampleTargets(['order-detail.approval', 'order-detail.procurement', 'order-detail.shipment']));
    expect(orderDetailSteps.map(s => s.target)).toEqual(['order-detail.approval', 'order-detail.procurement', 'order-detail.shipment']);

    const procurementSteps = buildLocalPageGuideSteps('procurement', sampleTargets(['procurement.tab.purchase', 'procurement.create']));
    expect(procurementSteps.map(s => s.target)).toEqual(['procurement.tab.purchase', 'procurement.create']);

    const productionSteps = buildLocalPageGuideSteps('production-board', sampleTargets(['production.board', 'production.release']));
    expect(productionSteps.map(s => s.target)).toEqual(['production.board', 'production.release']);

    const qcSteps = buildLocalPageGuideSteps('qc-workbench', sampleTargets(['qc.tab.pending', 'qc.claim', 'qc.submit-report']));
    expect(qcSteps.map(s => s.target)).toEqual(['qc.tab.pending', 'qc.claim', 'qc.submit-report']);

    const shipmentsSteps = buildLocalPageGuideSteps('shipments', sampleTargets(['shipments.tab.plans', 'shipping-plans.create', 'shipping-plans.convert']));
    expect(shipmentsSteps.map(s => s.target)).toEqual(['shipments.tab.plans', 'shipping-plans.create', 'shipping-plans.convert']);

    const financeSteps = buildLocalPageGuideSteps('payment-vouchers', sampleTargets(['finance.register-receipt', 'finance.reconcile-confirm']));
    expect(financeSteps.map(s => s.target)).toEqual(['finance.register-receipt', 'finance.reconcile-confirm']);
  });

  it('falls back to generic steps for unknown pages with visible targets', () => {
    const steps = buildLocalPageGuideSteps('custom-view', [
      { key: 'custom.export', label: '导出报表', kind: 'button' },
      { key: 'custom.filter', label: '按月筛选', kind: 'input' },
    ]);
    expect(steps.map(s => s.target)).toEqual(['custom.export', 'custom.filter']);
  });
});

describe('AiGuideProvider and useAiGuide', () => {
  it('starts local page guide, renders spotlight, and resets automatically when resetKey changes', () => {
    let api: ReturnType<typeof useAiGuide> | null = null;

    function Page({ view }: { view: string }) {
      api = useAiGuide();
      const btnRef = React.useRef<HTMLButtonElement>(null);
      React.useLayoutEffect(() => {
        if (btnRef.current) setBox(btnRef.current, 120, 40, 100, 100);
      }, []);
      return React.createElement(
        'div',
        null,
        React.createElement(
          'button',
          { ref: btnRef, type: 'button', 'data-ai-guide': 'orders.create', 'data-ai-guide-label': '新建订单' },
          '新建订单',
        ),
        React.createElement('span', { 'data-view': view }),
      );
    }

    function Harness({ view }: { view: string }) {
      return React.createElement(
        MistRoot,
        null,
        React.createElement(
          AiGuideProvider,
          { resetKey: view },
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
    let started = false;
    act(() => {
      started = api!.startLocalPageGuide('orders');
    });
    expect(started).toBe(true);
    expect(api!.activeGuide?.steps[0].target).toBe('orders.create');
    expect(container.querySelector('.mist-guide-spotlight')).not.toBeNull();

    // 切换路由时自动收起旧页引导
    act(() => root.render(React.createElement(Harness, { view: 'finance' })));
    expect(api!.activeGuide).toBeNull();
    expect(container.querySelector('.mist-guide-spotlight')).toBeNull();
  });
});
