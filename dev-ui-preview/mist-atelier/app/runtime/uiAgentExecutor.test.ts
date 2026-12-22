// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Checkbox, MistRoot, Switch } from '../../../../components/mist';
import { AutocompleteInput } from '../../../../components/mist/AutocompleteInput';
import { OptionInput } from '../pages/OptionInput';
import { AiGuideProvider, scanVisibleGuideTargets, useAiGuide } from './aiGuide';
import {
  DEFAULT_AGENT_STEP_DELAY_MS,
  UiAgentExecutor,
  findComboboxOptions,
  hasExecutableAgentSteps,
  isSensitiveActionTarget,
  isSensitiveElement,
  normalizeDateInputValue,
  normalizeDateTimeLocalInputValue,
  normalizeMonthInputValue,
  normalizeNumberInputValue,
  normalizeTimeInputValue,
  resolveClickableDescendant,
  setReactControlValue,
  type UiAgentExecutionState,
} from './uiAgentExecutor';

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

function setBox(el: HTMLElement, width = 140, height = 38, left = 40, top = 40) {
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

async function flushMicrotasks(rounds = 6) {
  for (let i = 0; i < rounds; i++) {
    await act(async () => {
      await Promise.resolve();
    });
  }
}

afterEach(() => {
  vi.useRealTimers();
  cleanups.splice(0).reverse().forEach(fn => fn());
  document.body.replaceChildren();
  window.history.replaceState(null, '', '/');
});

describe('uiAgentExecutor safety gate & React control binding', () => {
  it('hard-blocks sensitive commit/approval/finance/delete click targets while allowing safe modal/tab/nav actions', () => {
    const blockedCases: Array<[string, string]> = [
      ['orders.submit', '提交订单'],
      ['company-profile.save', '保存资料'],
      ['approvals.approve', '批准放行'],
      ['order.confirm', '确认生效'],
      ['record.delete', '删除草稿'],
      ['invoice.void', '作废发票'],
      ['finance.pay', '立即付款'],
      ['finance.transfer', '打款'],
      ['finance.receipt', '登记收款'],
      ['invoice.issue', '开票'],
      ['email.send', '发送邮件'],
      ['shipment.release', '放行发运'],
      ['field:submit-btn', 'Submit Order'],
      ['field:save_draft', 'Save'],
      ['field:confirm-pay', 'Confirm Payment'],
    ];

    for (const [target, title] of blockedCases) {
      expect(
        isSensitiveActionTarget({ target, title, tip: '操作', action: 'click' }),
        `should block ${target} / ${title}`,
      ).toBe(true);
    }

    const submitBtn = document.createElement('button');
    submitBtn.type = 'submit';
    submitBtn.textContent = '继续';
    expect(isSensitiveActionTarget({ target: 'field:next', title: '继续', tip: '继续', action: 'click' }, submitBtn)).toBe(true);

    const safeCases: Array<[string, string]> = [
      ['orders.create', '新建销售订单'],
      ['order-source.manual', '手工新建订单'],
      ['orders.tab.garment', '成衣订单'],
      ['order-create.next', '进入下一步'],
      ['nav.orders', '前往销售订单'],
    ];
    for (const [target, title] of safeCases) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.textContent = title;
      expect(
        isSensitiveActionTarget({ target, title, tip: '打开', action: 'click' }, btn),
        `should allow safe target ${target} / ${title}`,
      ).toBe(false);
    }

    expect(hasExecutableAgentSteps([{ target: 'orders.create', title: '新建', tip: '提示' }])).toBe(false);
    expect(hasExecutableAgentSteps([{ target: 'orders.create', title: '新建', tip: '提示', action: 'highlight' }])).toBe(false);
    expect(hasExecutableAgentSteps([{ target: 'orders.create', title: '新建', tip: '提示', action: 'click' }])).toBe(true);
    expect(hasExecutableAgentSteps([{ target: 'field:qty', title: '填数量', tip: '提示', action: 'fill', value: '500' }])).toBe(true);
  });

  it('triggers React controlled input, textarea, and select updates with derived calculation', () => {
    function OrderCalcForm() {
      const [qty, setQty] = React.useState('10');
      const [price, setPrice] = React.useState('5');
      const [currency, setCurrency] = React.useState('USD');
      const [note, setNote] = React.useState('');
      const total = (Number(qty) || 0) * (Number(price) || 0);
      return React.createElement(
        'div',
        null,
        React.createElement('input', { name: 'qty', value: qty, onChange: (e: React.ChangeEvent<HTMLInputElement>) => setQty(e.target.value) }),
        React.createElement('input', { name: 'price', value: price, onChange: (e: React.ChangeEvent<HTMLInputElement>) => setPrice(e.target.value) }),
        React.createElement(
          'select',
          { name: 'currency', value: currency, onChange: (e: React.ChangeEvent<HTMLSelectElement>) => setCurrency(e.target.value) },
          React.createElement('option', { value: 'USD' }, '美元 USD'),
          React.createElement('option', { value: 'CNY' }, '人民币 CNY'),
          React.createElement('option', { value: 'EUR' }, '欧元 EUR'),
        ),
        React.createElement('textarea', { name: 'note', value: note, onChange: (e: React.ChangeEvent<HTMLTextAreaElement>) => setNote(e.target.value) }),
        React.createElement('output', { 'data-testid': 'total' }, `${currency} ${total}`),
        React.createElement('output', { 'data-testid': 'note-mirror' }, note),
      );
    }

    const container = render(React.createElement(OrderCalcForm));
    const qtyEl = container.querySelector<HTMLInputElement>('input[name="qty"]')!;
    const priceEl = container.querySelector<HTMLInputElement>('input[name="price"]')!;
    const currencyEl = container.querySelector<HTMLSelectElement>('select[name="currency"]')!;
    const noteEl = container.querySelector<HTMLTextAreaElement>('textarea[name="note"]')!;

    act(() => {
      expect(setReactControlValue(qtyEl, '200')).toBe(true);
      expect(setReactControlValue(priceEl, '12.5')).toBe(true);
      // select 按可见文本匹配
      expect(setReactControlValue(currencyEl, '人民币 CNY')).toBe(true);
      expect(setReactControlValue(noteEl, '首批加急空运')).toBe(true);
    });

    expect(container.querySelector('[data-testid="total"]')?.textContent).toBe('CNY 2500');
    expect(container.querySelector('[data-testid="note-mirror"]')?.textContent).toBe('首批加急空运');

    // select 按 value 匹配
    act(() => {
      expect(setReactControlValue(currencyEl, 'EUR')).toBe(true);
    });
    expect(container.querySelector('[data-testid="total"]')?.textContent).toBe('EUR 2500');
  });
});

describe('UiAgentExecutor workflow orchestration', () => {
  it('executes navigate -> safe click -> fill -> select and downgrades sensitive click to confirm_gate without clicking', async () => {
    const submitClicked = vi.fn();
    const navigatedTo: string[] = [];

    function DemoWorkflowApp() {
      const [view, setView] = React.useState('home');
      const [modalOpen, setModalOpen] = React.useState(false);
      const [customer, setCustomer] = React.useState('');
      const [currency, setCurrency] = React.useState('USD');

      React.useEffect(() => {
        (window as unknown as { __setDemoView?: (v: string) => void }).__setDemoView = setView;
        return () => {
          delete (window as unknown as { __setDemoView?: (v: string) => void }).__setDemoView;
        };
      }, []);

      const rootRef = React.useRef<HTMLDivElement>(null);
      React.useLayoutEffect(() => {
        if (!rootRef.current) return;
        for (const el of rootRef.current.querySelectorAll<HTMLElement>('button, input, select')) {
          setBox(el);
        }
      }, [view, modalOpen]);

      return React.createElement(
        'div',
        { ref: rootRef, className: 'mist-root' },
        React.createElement(
          'main',
          { className: 'mist-canvas' },
          view === 'orders'
            ? React.createElement(
                'button',
                { type: 'button', 'data-ai-guide': 'orders.create', onClick: () => setModalOpen(true) },
                '新建订单',
              )
            : null,
        ),
        modalOpen
          ? React.createElement(
              'div',
              { role: 'dialog', 'aria-modal': 'true' },
              React.createElement('input', {
                name: 'customerName',
                'aria-label': '客户名称',
                value: customer,
                onChange: (e: React.ChangeEvent<HTMLInputElement>) => setCustomer(e.target.value),
              }),
              React.createElement(
                'select',
                {
                  name: 'currency',
                  'aria-label': '币种',
                  value: currency,
                  onChange: (e: React.ChangeEvent<HTMLSelectElement>) => setCurrency(e.target.value),
                },
                React.createElement('option', { value: 'USD' }, 'USD'),
                React.createElement('option', { value: 'CNY' }, 'CNY'),
              ),
              React.createElement(
                'button',
                { type: 'button', 'data-ai-guide': 'orders.submit', onClick: submitClicked },
                '提交订单',
              ),
            )
          : null,
      );
    }

    const container = render(React.createElement(DemoWorkflowApp));
    const states: UiAgentExecutionState[] = [];
    const executor = new UiAgentExecutor({
      stepDelayMs: 0,
      waitTimeoutMs: 1000,
      getRoot: () => container.querySelector<HTMLElement>('.mist-root'),
      onNavigate: (view) => {
        navigatedTo.push(view);
        window.history.replaceState(null, '', `/?view=${encodeURIComponent(view)}`);
        act(() => {
          (window as unknown as { __setDemoView?: (v: string) => void }).__setDemoView?.(view);
        });
      },
      onStateChange: state => states.push(state),
    });

    executor.start([
      { target: 'nav.orders', title: '前往订单页', tip: '进入销售订单', action: 'navigate', value: 'orders' },
      { target: 'orders.create', title: '打开新建窗口', tip: '点击新建订单', action: 'click' },
      { target: 'field:customerName', title: '填写客户', tip: '填入签约客户', action: 'fill', value: '北欧织造集团', inModal: true },
      { target: 'field:currency', title: '选择币种', tip: '切换人民币', action: 'select', value: 'CNY', inModal: true },
      // 故意传 action: 'click' 指向高风险「提交订单」，必须被硬性安全拦截并降级为 confirm_gate！
      { target: 'orders.submit', title: '提交订单', tip: '请核对后点击提交', action: 'click', inModal: true },
    ]);

    await flushMicrotasks(12);

    expect(navigatedTo).toEqual(['orders']);
    expect(container.querySelector<HTMLInputElement>('input[name="customerName"]')?.value).toBe('北欧织造集团');
    expect(container.querySelector<HTMLSelectElement>('select[name="currency"]')?.value).toBe('CNY');
    // 铁律验证：严禁自动点击高风险提交按钮
    expect(submitClicked).not.toHaveBeenCalled();

    const latest = executor.getState();
    expect(latest.status).toBe('waiting_confirm');
    expect(latest.safetyDowngraded).toBe(true);
    expect(latest.activeIndex).toBe(4);
    expect(latest.statusText).toContain('核对后点击确认');

    // 用户本人点击提交后，推进完成
    act(() => {
      container.querySelector<HTMLButtonElement>('[data-ai-guide="orders.submit"]')?.click();
      executor.advanceFromConfirmGate();
    });
    await flushMicrotasks(6);
    expect(submitClicked).toHaveBeenCalledTimes(1);
    expect(executor.getState().status).toBe('completed');
    expect(states.length).toBeGreaterThan(3);
  });

  it('supports pause/resume and takeover while preserving already-filled values', async () => {
    vi.useFakeTimers();

    function SimpleForm() {
      const [a, setA] = React.useState('');
      const [b, setB] = React.useState('');
      const refA = React.useRef<HTMLInputElement>(null);
      const refB = React.useRef<HTMLInputElement>(null);
      React.useLayoutEffect(() => {
        if (refA.current) setBox(refA.current);
        if (refB.current) setBox(refB.current, 140, 38, 40, 100);
      }, []);
      return React.createElement(
        'div',
        { className: 'mist-root' },
        React.createElement('input', { ref: refA, name: 'fieldA', value: a, onChange: (e: React.ChangeEvent<HTMLInputElement>) => setA(e.target.value) }),
        React.createElement('input', { ref: refB, name: 'fieldB', value: b, onChange: (e: React.ChangeEvent<HTMLInputElement>) => setB(e.target.value) }),
      );
    }

    const container = render(React.createElement(SimpleForm));
    const executor = new UiAgentExecutor({
      stepDelayMs: 200,
      waitTimeoutMs: 1000,
      getRoot: () => container.querySelector<HTMLElement>('.mist-root'),
    });

    executor.start([
      { target: 'field:fieldA', title: '填字段 A', tip: '填入 A', action: 'fill', value: '值A' },
      { target: 'field:fieldB', title: '填字段 B', tip: '填入 B', action: 'fill', value: '值B' },
    ]);

    // 让第一步逐字完成填写并进入暂停
    await act(async () => {
      await vi.advanceTimersByTimeAsync(280);
    });
    expect(container.querySelector<HTMLInputElement>('input[name="fieldA"]')?.value).toBe('值A');

    executor.pause();
    expect(executor.getState().status).toBe('paused');

    await act(async () => {
      await vi.advanceTimersByTimeAsync(1000);
    });
    // 暂停期间第二步绝不执行
    expect(container.querySelector<HTMLInputElement>('input[name="fieldB"]')?.value).toBe('');

    // 点「我来接管」：立即停止，保留字段 A 已填的值，字段 B 保持空
    executor.takeover();
    expect(executor.getState().status).toBe('taken_over');
    expect(container.querySelector<HTMLInputElement>('input[name="fieldA"]')?.value).toBe('值A');
    expect(container.querySelector<HTMLInputElement>('input[name="fieldB"]')?.value).toBe('');

    // 重新测试 resume 完整跑通
    executor.start([
      { target: 'field:fieldB', title: '填字段 B', tip: '填入 B', action: 'fill', value: '恢复后填写' },
    ]);
    executor.pause();
    expect(executor.getState().status).toBe('paused');
    executor.resume();
    expect(executor.getState().status).toBe('running');
    await act(async () => {
      await vi.advanceTimersByTimeAsync(800);
    });
    expect(container.querySelector<HTMLInputElement>('input[name="fieldB"]')?.value).toBe('恢复后填写');
    expect(executor.getState().status).toBe('completed');
  });
});

describe('AiGuideProvider + AiGuideOverlay collaborative execution UI', () => {
  it('renders top floating agent bar, pauses/resumes, handles confirm_gate and Esc takeover cleanly, and keeps pure highlight backward-compatible', async () => {
    let api: ReturnType<typeof useAiGuide> | null = null;
    const confirmClicked = vi.fn();

    function Page() {
      api = useAiGuide();
      const [po, setPo] = React.useState('');
      const poRef = React.useRef<HTMLInputElement>(null);
      const saveRef = React.useRef<HTMLButtonElement>(null);

      React.useLayoutEffect(() => {
        if (poRef.current) setBox(poRef.current, 180, 36, 60, 80);
        if (saveRef.current) setBox(saveRef.current, 120, 36, 60, 140);
      }, []);

      return React.createElement(
        'div',
        { className: 'mist-canvas' },
        React.createElement('input', {
          ref: poRef,
          name: 'poNumber',
          'aria-label': '客户 PO 号',
          value: po,
          onChange: (e: React.ChangeEvent<HTMLInputElement>) => setPo(e.target.value),
        }),
        React.createElement(
          'button',
          { ref: saveRef, type: 'button', 'data-ai-guide': 'orders.save', onClick: confirmClicked },
          '保存订单',
        ),
      );
    }

    const container = render(
      React.createElement(
        MistRoot,
        null,
        React.createElement(
          AiGuideProvider,
          { scopeKey: 'ws-1:u-1', currentView: 'orders/new', agentStepDelayMs: 0 },
          React.createElement(Page),
        ),
      ),
    );

    // 1. 纯 highlight 保持原有只读模式，不进入协同状态条
    act(() => {
      expect(api!.startGuide([{ target: 'orders.save', title: '保存订单', tip: '点击保存' }])).toBe(true);
    });
    expect(api!.agentStatus).toBe('idle');
    expect(container.querySelector('.mist-ui-agent-bar')).toBeNull();
    expect(container.querySelector('.mist-guide-spotlight')).not.toBeNull();

    // 2. 启动含 fill + confirm_gate 的协同任务
    act(() => {
      expect(
        api!.startGuide([
          { target: 'field:poNumber', title: '填写客户 PO 号', tip: '自动填入 PO', action: 'fill', value: 'PO-2026-8899' },
          { target: 'orders.save', title: '确认保存', tip: '请核对 PO 号后点击保存', action: 'confirm_gate' },
        ]),
      ).toBe(true);
    });

    await flushMicrotasks(10);

    expect(container.querySelector<HTMLInputElement>('input[name="poNumber"]')?.value).toBe('PO-2026-8899');
    expect(confirmClicked).not.toHaveBeenCalled();
    expect(api!.agentStatus).toBe('waiting_confirm');

    const agentBar = container.querySelector<HTMLElement>('.mist-ui-agent-bar');
    expect(agentBar).not.toBeNull();
    expect(agentBar?.textContent).toContain('已填好，请核对后点击确认');
    expect(agentBar?.textContent).toContain('我来接管');

    // 按 Esc 立即接管：关闭浮层与状态条，但完整保留已填的 PO 号
    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    expect(api!.agentStatus).toBe('taken_over');
    expect(api!.activeGuide).toBeNull();
    expect(container.querySelector('.mist-ui-agent-bar')).toBeNull();
    expect(container.querySelector<HTMLInputElement>('input[name="poNumber"]')?.value).toBe('PO-2026-8899');
  });
});

describe('W49 custom combobox auto-selection & graceful fallback', () => {
  it('uses 480ms as the default stepDelayMs', () => {
    expect(DEFAULT_AGENT_STEP_DELAY_MS).toBe(480);
  });

  it('opens button[role="combobox"], waits for listbox options, selects matching option by text/contains/value, and closes the popup', async () => {
    function CustomComboboxPage() {
      const [open, setOpen] = React.useState(false);
      const [customer, setCustomer] = React.useState('');
      const [seasonOpen, setSeasonOpen] = React.useState(false);
      const [season, setSeason] = React.useState('');
      const customerRef = React.useRef<HTMLButtonElement>(null);
      const seasonRef = React.useRef<HTMLButtonElement>(null);

      React.useLayoutEffect(() => {
        if (customerRef.current) setBox(customerRef.current, 180, 36, 40, 40);
        if (seasonRef.current) setBox(seasonRef.current, 180, 36, 40, 100);
      }, []);

      return React.createElement(
        'div',
        { className: 'mist-root' },
        React.createElement(
          'button',
          {
            ref: customerRef,
            type: 'button',
            role: 'combobox',
            name: 'customer',
            'aria-label': '客户',
            'aria-expanded': open,
            'aria-controls': open ? 'customer-listbox' : undefined,
            onClick: () => setOpen(prev => !prev),
          },
          customer || '请选择客户',
        ),
        open
          ? React.createElement(
              'div',
              { id: 'customer-listbox', role: 'listbox' },
              React.createElement(
                'button',
                {
                  type: 'button',
                  role: 'option',
                  'data-value': 'cust-01',
                  onClick: () => {
                    setCustomer('上海华纺实业');
                    setOpen(false);
                  },
                },
                '上海华纺实业',
              ),
              React.createElement(
                'button',
                {
                  type: 'button',
                  role: 'option',
                  'data-value': 'cust-02',
                  onClick: () => {
                    setCustomer('杭州恒源纺织');
                    setOpen(false);
                  },
                },
                '杭州恒源纺织',
              ),
            )
          : null,
        React.createElement(
          'button',
          {
            ref: seasonRef,
            type: 'button',
            role: 'combobox',
            name: 'season',
            'aria-label': '季节',
            'aria-expanded': seasonOpen,
            'aria-controls': seasonOpen ? 'season-listbox' : undefined,
            onClick: () => setSeasonOpen(prev => !prev),
          },
          season || '请选择季节',
        ),
        seasonOpen
          ? React.createElement(
              'div',
              { id: 'season-listbox', role: 'listbox' },
              React.createElement(
                'button',
                {
                  type: 'button',
                  role: 'option',
                  'data-value': 'S27',
                  onClick: () => {
                    setSeason('2027 春夏 (S27)');
                    setSeasonOpen(false);
                  },
                },
                '2027 春夏 (S27)',
              ),
              React.createElement(
                'button',
                {
                  type: 'button',
                  role: 'option',
                  'data-value': 'F27',
                  onClick: () => {
                    setSeason('2027 秋冬 (F27)');
                    setSeasonOpen(false);
                  },
                },
                '2027 秋冬 (F27)',
              ),
            )
          : null,
        React.createElement('output', { 'data-testid': 'selected-summary' }, `${customer}|${season}`),
      );
    }

    const container = render(React.createElement(CustomComboboxPage));
    const states: UiAgentExecutionState[] = [];
    const executor = new UiAgentExecutor({
      stepDelayMs: 0,
      waitTimeoutMs: 500,
      getRoot: () => container.querySelector('.mist-root'),
      onStateChange: s => states.push(s),
    });

    await act(async () => {
      executor.start([
        // action: 'select' 按包含文本匹配
        { target: 'field:customer', title: '选择客户', tip: '自动选择客户', action: 'select', value: '华纺' },
        // action: 'fill' 命中 button[role="combobox"] 时也应自动点选（按 data-value 匹配）
        { target: 'field:season', title: '选择季节', tip: '自动选择季节', action: 'fill', value: 'f27' },
      ]);
      await new Promise(resolve => setTimeout(resolve, 60));
    });

    expect(container.querySelector('[data-testid="selected-summary"]')?.textContent).toBe('上海华纺实业|2027 秋冬 (F27)');
    expect(container.querySelector('button[name="customer"]')?.getAttribute('aria-expanded')).toBe('false');
    expect(container.querySelector('button[name="season"]')?.getAttribute('aria-expanded')).toBe('false');
    expect(states.at(-1)?.status).toBe('completed');
  });

  it('gracefully pauses for manual selection when no matching option exists in custom combobox', async () => {
    function UnmatchedComboboxPage() {
      const [open, setOpen] = React.useState(false);
      const [val, setVal] = React.useState('');
      const [po, setPo] = React.useState('');
      const btnRef = React.useRef<HTMLButtonElement>(null);
      const poRef = React.useRef<HTMLInputElement>(null);

      React.useLayoutEffect(() => {
        if (btnRef.current) setBox(btnRef.current, 180, 36, 40, 40);
        if (poRef.current) setBox(poRef.current, 180, 36, 40, 100);
      }, []);

      return React.createElement(
        'div',
        { className: 'mist-root' },
        React.createElement(
          'button',
          {
            ref: btnRef,
            type: 'button',
            role: 'combobox',
            name: 'customer',
            'aria-expanded': open,
            'aria-controls': open ? 'unmatched-listbox' : undefined,
            onClick: () => setOpen(true),
          },
          val || '请选择客户',
        ),
        open
          ? React.createElement(
              'div',
              { id: 'unmatched-listbox', role: 'listbox' },
              React.createElement(
                'button',
                {
                  type: 'button',
                  role: 'option',
                  onClick: () => {
                    setVal('上海华纺');
                    setOpen(false);
                  },
                },
                '上海华纺',
              ),
            )
          : null,
        React.createElement('input', {
          ref: poRef,
          name: 'poNumber',
          value: po,
          onChange: (e: React.ChangeEvent<HTMLInputElement>) => setPo(e.target.value),
        }),
      );
    }

    const container = render(React.createElement(UnmatchedComboboxPage));
    const executor = new UiAgentExecutor({
      stepDelayMs: 0,
      waitTimeoutMs: 300,
      getRoot: () => container.querySelector('.mist-root'),
    });

    await act(async () => {
      executor.start([
        { target: 'field:customer', title: '选择客户', tip: '选择客户', action: 'select', value: '不存在的客户' },
        { target: 'field:poNumber', title: '填写 PO 号', tip: '填写 PO', action: 'fill', value: 'PO-9988' },
      ]);
      await new Promise(resolve => setTimeout(resolve, 60));
    });

    // 未找到匹配项时不报错，优雅降级为 waiting_confirm 提示用户手工选择
    expect(executor.getState().status).toBe('waiting_confirm');
    expect(executor.getState().statusText).toContain('手动选择');
    expect(container.querySelector<HTMLInputElement>('input[name="poNumber"]')?.value).toBe('');

    // 用户手工选择后推进，继续完成后续步骤
    await act(async () => {
      executor.advanceFromConfirmGate();
      await new Promise(resolve => setTimeout(resolve, 60));
    });

    expect(container.querySelector<HTMLInputElement>('input[name="poNumber"]')?.value).toBe('PO-9988');
    expect(executor.getState().status).toBe('completed');
  });

  it('fills input[role="combobox"] (AutocompleteInput) and clicks matching option when popup opens', async () => {
    function AutoCompletePage() {
      const [spec, setSpec] = React.useState('');
      const inputRef = React.useRef<HTMLInputElement>(null);

      React.useLayoutEffect(() => {
        if (inputRef.current) setBox(inputRef.current, 180, 36, 40, 40);
      }, []);

      return React.createElement(
        MistRoot,
        null,
        React.createElement(AutocompleteInput, {
          ref: inputRef,
          name: 'fabricSpec',
          list: 'exec-fabric-list',
          'data-ai-free-text': 'false',
          value: spec,
          onChange: (e: React.ChangeEvent<HTMLInputElement>) => setSpec(e.target.value),
        }),
        React.createElement(
          'datalist',
          { id: 'exec-fabric-list' },
          React.createElement('option', { value: '21S 全棉斜纹' }),
          React.createElement('option', { value: '32S 人棉平纹' }),
        ),
        React.createElement('output', { 'data-testid': 'spec-out' }, spec),
      );
    }

    const container = render(React.createElement(AutoCompletePage));
    const executor = new UiAgentExecutor({
      stepDelayMs: 0,
      waitTimeoutMs: 400,
      getRoot: () => container.querySelector('.mist-root'),
    });

    await act(async () => {
      executor.start([
        { target: 'field:fabricSpec', title: '填写面料规格', tip: '输入并点选', action: 'fill', value: '全棉斜纹' },
      ]);
      await new Promise(resolve => setTimeout(resolve, 60));
    });

    // 模糊唯一匹配“21S 全棉斜纹”应自动顺手点选完整值
    expect(container.querySelector('[data-testid="spec-out"]')?.textContent).toBe('21S 全棉斜纹');
    expect(executor.getState().status).toBe('completed');
  });

  it('W50 signals shouldContinueAfterMount on safe navigate/click completion, and suppresses it when downgraded to confirm_gate', async () => {
    const root = document.createElement('div');
    root.className = 'mist-root';
    const openBtn = document.createElement('button');
    openBtn.type = 'button';
    openBtn.dataset.aiGuide = 'orders.create';
    openBtn.textContent = '新建订单';
    setBox(openBtn);
    const submitBtn = document.createElement('button');
    submitBtn.type = 'button';
    submitBtn.dataset.aiGuide = 'orders.submit';
    submitBtn.textContent = '提交订单';
    setBox(submitBtn, 120, 38, 40, 100);
    root.append(openBtn, submitBtn);
    document.body.append(root);

    const executor = new UiAgentExecutor({
      stepDelayMs: 0,
      waitTimeoutMs: 300,
      getRoot: () => root,
    });

    // 安全开窗点击带 continueAfterMount: true → 完成后发出 shouldContinueAfterMount: true
    executor.start([
      { target: 'orders.create', title: '打开新建窗口', tip: '点击新建', action: 'click', continueAfterMount: true },
    ]);
    await flushMicrotasks(8);
    expect(executor.getState().status).toBe('completed');
    expect(executor.getState().shouldContinueAfterMount).toBe(true);
    expect(executor.getState().completedSteps).toBe(1);

    // 敏感提交按钮即便误带 continueAfterMount: true，被安全降级为 confirm_gate 后绝不发出 shouldContinueAfterMount
    executor.start([
      { target: 'orders.submit', title: '提交订单', tip: '请确认', action: 'click', continueAfterMount: true },
    ]);
    await flushMicrotasks(8);
    expect(executor.getState().status).toBe('waiting_confirm');
    expect(executor.getState().safetyDowngraded).toBe(true);

    executor.advanceFromConfirmGate();
    await flushMicrotasks(8);
    expect(executor.getState().status).toBe('completed');
    expect(executor.getState().shouldContinueAfterMount).toBe(false);
  });

  it('W55 matches trade synonyms uniquely on select/combobox and safely pauses with top-3 similar options on ties', async () => {
    function TradeTermsForm() {
      const [currency, setCurrency] = React.useState('EUR');
      const [paymentSingle, setPaymentSingle] = React.useState('');
      const [paymentAmbiguous, setPaymentAmbiguous] = React.useState('');
      const [remark, setRemark] = React.useState('');
      const rootRef = React.useRef<HTMLDivElement>(null);

      React.useLayoutEffect(() => {
        if (!rootRef.current) return;
        for (const el of rootRef.current.querySelectorAll<HTMLElement>('select, input')) {
          setBox(el, 180, 36, 40, 40);
        }
      }, []);

      return React.createElement(
        'div',
        { ref: rootRef, className: 'mist-root' },
        React.createElement(
          'select',
          { name: 'currency', value: currency, onChange: (e: React.ChangeEvent<HTMLSelectElement>) => setCurrency(e.target.value) },
          React.createElement('option', { value: 'USD' }, '美元 USD'),
          React.createElement('option', { value: 'CNY' }, '人民币 CNY'),
          React.createElement('option', { value: 'EUR' }, '欧元 EUR'),
        ),
        React.createElement(
          'select',
          { name: 'paymentSingle', value: paymentSingle, onChange: (e: React.ChangeEvent<HTMLSelectElement>) => setPaymentSingle(e.target.value) },
          React.createElement('option', { value: '' }, '请选择付款条款'),
          React.createElement('option', { value: 'tt30_pre' }, 'T/T 30% 定金，70% 发货前付清'),
          React.createElement('option', { value: 'lc_sight' }, 'L/C 即期信用证'),
        ),
        React.createElement(
          'select',
          { name: 'paymentAmbiguous', value: paymentAmbiguous, onChange: (e: React.ChangeEvent<HTMLSelectElement>) => setPaymentAmbiguous(e.target.value) },
          React.createElement('option', { value: '' }, '请选择付款条款'),
          React.createElement('option', { value: 'tt30_pre' }, 'T/T 30% 定金，70% 发货前付清'),
          React.createElement('option', { value: 'tt30_bl' }, 'T/T 30% 定金，70% 见提单副本'),
          React.createElement('option', { value: 'lc_sight' }, 'L/C 即期信用证'),
        ),
        React.createElement('input', { name: 'remark', value: remark, onChange: (e: React.ChangeEvent<HTMLInputElement>) => setRemark(e.target.value) }),
        React.createElement('output', { 'data-testid': 'summary' }, `${currency}|${paymentSingle}|${paymentAmbiguous}|${remark}`),
      );
    }

    const container = render(React.createElement(TradeTermsForm));
    const currencyEl = container.querySelector<HTMLSelectElement>('select[name="currency"]')!;
    const singleEl = container.querySelector<HTMLSelectElement>('select[name="paymentSingle"]')!;
    const ambiguousEl = container.querySelector<HTMLSelectElement>('select[name="paymentAmbiguous"]')!;

    // 同义词唯一高分匹配：美金 -> 美元 USD；人民币 -> CNY；预付 -> 定金
    act(() => {
      expect(setReactControlValue(currencyEl, '美金')).toBe(true);
      expect(setReactControlValue(singleEl, 'T/T 30% 预付')).toBe(true);
      // 存在多个同分相近项时，绝不瞎选，返回 false
      expect(setReactControlValue(ambiguousEl, 'T/T 30% 预付')).toBe(false);
    });
    expect(currencyEl.value).toBe('USD');
    expect(singleEl.value).toBe('tt30_pre');
    expect(ambiguousEl.value).toBe('');

    act(() => {
      expect(setReactControlValue(currencyEl, 'CNY')).toBe(true);
    });
    expect(currencyEl.value).toBe('CNY');

    // 执行器遇到多同分相近项时，安全停顿在 waiting_confirm 并写入前 3 个相近真实选项名，绝不报 error 死卡
    const executor = new UiAgentExecutor({
      stepDelayMs: 0,
      waitTimeoutMs: 300,
      getRoot: () => container.querySelector('.mist-root'),
    });
    await act(async () => {
      executor.start([
        { target: 'field:paymentAmbiguous', title: '选择付款方式', tip: '选择付款方式', action: 'select', value: 'T/T 30% 预付' },
        { target: 'field:remark', title: '填备注', tip: '填备注', action: 'fill', value: '首批空运' },
      ]);
      await new Promise(resolve => setTimeout(resolve, 60));
    });

    expect(executor.getState().status).toBe('waiting_confirm');
    expect(executor.getState().statusText).toContain('请从相近项选择：');
    expect(executor.getState().statusText).toContain('T/T 30% 定金');
    expect(ambiguousEl.value).toBe('');

    // 用户手选后推进，继续完成后续填表
    await act(async () => {
      executor.advanceFromConfirmGate();
      await new Promise(resolve => setTimeout(resolve, 60));
    });
    expect(container.querySelector<HTMLInputElement>('input[name="remark"]')?.value).toBe('首批空运');
    expect(executor.getState().status).toBe('completed');
  });

  it('W55 waits for visible .mist-skeleton in .mist-canvas to disappear before counting multi-page tour dwell time', async () => {
    vi.useFakeTimers();
    const root = document.createElement('div');
    root.className = 'mist-root';
    const canvas = document.createElement('main');
    canvas.className = 'mist-canvas';
    root.append(canvas);
    document.body.append(root);

    const navigated: string[] = [];
    const skeleton = document.createElement('div');
    skeleton.className = 'mist-skeleton';
    setBox(skeleton, 300, 18, 20, 20);

    const executor = new UiAgentExecutor({
      stepDelayMs: 100,
      waitTimeoutMs: 500,
      getRoot: () => root,
      onNavigate: (view) => {
        navigated.push(view);
        window.history.replaceState(null, '', `/?view=${encodeURIComponent(view)}`);
        if (view === 'orders') {
          canvas.append(skeleton);
        }
      },
    });

    executor.start([
      { target: 'nav.orders', title: '销售订单', tip: '查看订单', action: 'navigate', value: 'orders' },
      { target: 'nav.crm', title: '客户管理', tip: '查看客户', action: 'navigate', value: 'crm' },
    ]);

    // 1) 前置飞向菜单 100ms 后触发切到 orders，此时渲染了 .mist-skeleton
    await vi.advanceTimersByTimeAsync(150);
    expect(navigated).toEqual(['orders']);

    // 2) 骨架屏存在期间（1000ms），绝不会提前切到下一页 crm
    await vi.advanceTimersByTimeAsync(1000);
    expect(navigated).toEqual(['orders']);

    // 3) 移除骨架屏后才开始 1500ms 多页巡览停留计时：1000ms 时仍停在 orders
    skeleton.remove();
    await vi.advanceTimersByTimeAsync(1000);
    expect(navigated).toEqual(['orders']);

    // 4) 停留满 1500ms + 下一页切页前置延迟后，平滑切到 crm
    await vi.advanceTimersByTimeAsync(900);
    expect(navigated).toEqual(['orders', 'crm']);
    executor.stop();
  });

  it('W56 waits across two-stage .mist-skel loading (Suspense -> data fetch) and stops cleanly after pure multi-page tour without continuation', async () => {
    vi.useFakeTimers();
    const root = document.createElement('div');
    root.className = 'mist-root';
    const canvas = document.createElement('main');
    canvas.className = 'mist-canvas';
    root.append(canvas);
    document.body.append(root);

    const navigated: string[] = [];
    const states: UiAgentExecutionState[] = [];
    const routeSkel = document.createElement('span');
    routeSkel.className = 'mist-skel';
    setBox(routeSkel, 260, 16, 20, 20);
    const dataSkel = document.createElement('span');
    dataSkel.className = 'mist-skel';
    setBox(dataSkel, 320, 14, 20, 48);

    const executor = new UiAgentExecutor({
      stepDelayMs: 100,
      waitTimeoutMs: 500,
      getRoot: () => root,
      onNavigate: (view) => {
        navigated.push(view);
        window.history.replaceState(null, '', `/?view=${encodeURIComponent(view)}`);
        if (view === 'document-center') {
          canvas.append(routeSkel);
        }
      },
      onStateChange: (s) => states.push({ ...s }),
    });

    executor.start([
      { target: 'nav.document-center', title: '单据中心', tip: '集中查阅财务单据', action: 'navigate', value: 'document-center' },
      { target: 'nav.reports', title: '报表中心', tip: '月末核对经营报表', action: 'navigate', value: 'reports', continueAfterMount: true },
    ]);

    // 1) 切入 document-center，第 1 阶段路由骨架屏挂载
    await vi.advanceTimersByTimeAsync(160);
    expect(navigated).toEqual(['document-center']);

    // 2) 路由骨架屏 400ms 后卸载，仅隔 20ms 后数据骨架屏 .mist-skel 立即接力挂载（模拟 useEffect 拉取）
    await vi.advanceTimersByTimeAsync(400);
    routeSkel.remove();
    await vi.advanceTimersByTimeAsync(20);
    canvas.append(dataSkel);

    // 3) 数据骨架屏持续 1200ms 期间绝不能误以为加载完毕而提前切到 reports
    await vi.advanceTimersByTimeAsync(1200);
    expect(navigated).toEqual(['document-center']);

    // 4) 数据骨架屏移除后，需经过 100ms 稳定窗 + 1500ms 完整阅读停留，1200ms 时仍停在单据中心
    dataSkel.remove();
    await vi.advanceTimersByTimeAsync(1200);
    expect(navigated).toEqual(['document-center']);

    // 5) 读满停留后平滑切到末站 reports
    await vi.advanceTimersByTimeAsync(700);
    expect(navigated).toEqual(['document-center', 'reports']);

    // 6) 末站也稳定停留并自然收尾，即便末站误带 continueAfterMount: true 也不触发后续乱切页签
    await vi.advanceTimersByTimeAsync(2200);
    const completed = states.find(s => s.status === 'completed');
    expect(completed).toBeTruthy();
    expect(completed?.shouldContinueAfterMount).toBe(false);
    executor.stop();
  });

  it('normalizes Chinese/slash/dot/unpadded/relative date strings for input[type="date"] and rejects invalid dates', async () => {
    const base = new Date(2026, 11, 30); // 2026-12-30
    expect(normalizeDateInputValue('2026/12/25', base)).toBe('2026-12-25');
    expect(normalizeDateInputValue('2026.12.25', base)).toBe('2026-12-25');
    expect(normalizeDateInputValue('2026年12月25日', base)).toBe('2026-12-25');
    expect(normalizeDateInputValue('2026-1-5', base)).toBe('2026-01-05');
    expect(normalizeDateInputValue('20261225', base)).toBe('2026-12-25');
    expect(normalizeDateInputValue('今天', base)).toBe('2026-12-30');
    expect(normalizeDateInputValue('明天', base)).toBe('2026-12-31');
    expect(normalizeDateInputValue('后天', base)).toBe('2027-01-01');
    expect(normalizeDateInputValue('昨天', base)).toBe('2026-12-29');
    expect(normalizeDateInputValue('2026-02-30', base)).toBeNull();
    expect(normalizeDateInputValue('2026-13-01', base)).toBeNull();
    expect(normalizeDateInputValue('not-a-date', base)).toBeNull();

    function DateForm() {
      const [deliveryDate, setDeliveryDate] = React.useState('');
      return React.createElement(
        MistRoot,
        null,
        React.createElement('input', {
          type: 'date',
          'data-ai-guide': 'order.deliveryDate',
          value: deliveryDate,
          onChange: (e: React.ChangeEvent<HTMLInputElement>) => setDeliveryDate(e.target.value),
        }),
        React.createElement('output', { 'data-testid': 'date-out' }, deliveryDate),
      );
    }

    const container = render(React.createElement(DateForm));
    const dateInput = container.querySelector<HTMLInputElement>('[data-ai-guide="order.deliveryDate"]')!;
    setBox(dateInput, 200, 36, 40, 60);

    const executor = new UiAgentExecutor({
      stepDelayMs: 0,
      waitTimeoutMs: 300,
      getRoot: () => container,
    });

    await act(async () => {
      executor.start([
        { target: 'order.deliveryDate', title: '填写交期', tip: '自动归一日期格式', action: 'fill', value: '2026年1月5日' },
      ]);
      await flushMicrotasks(12);
    });
    expect(dateInput.value).toBe('2026-01-05');
    expect(container.querySelector('[data-testid="date-out"]')?.textContent).toBe('2026-01-05');

    await act(async () => {
      expect(setReactControlValue(dateInput, '2026/12/25')).toBe(true);
    });
    expect(container.querySelector('[data-testid="date-out"]')?.textContent).toBe('2026-12-25');

    await act(async () => {
      expect(setReactControlValue(dateInput, '2026-02-30')).toBe(false);
    });
    // Invalid date does not overwrite existing value silently
    expect(container.querySelector('[data-testid="date-out"]')?.textContent).toBe('2026-12-25');
    executor.stop();
  });

  it('toggles button[role="switch"] and input[type="checkbox"] accurately without flipping already-matching states', async () => {
    let switchClicks = 0;
    let checkboxClicks = 0;

    function ToggleForm() {
      const [autoSync, setAutoSync] = React.useState(false);
      const [includeTax, setIncludeTax] = React.useState(true);
      return React.createElement(
        MistRoot,
        null,
        React.createElement(
          'button',
          {
            type: 'button',
            role: 'switch',
            'aria-checked': autoSync,
            'data-ai-guide': 'mail.autoSync',
            onClick: () => {
              switchClicks++;
              setAutoSync(v => !v);
            },
          },
          '自动收件',
        ),
        React.createElement(
          'label',
          { className: 'mist-switch' },
          React.createElement('input', {
            type: 'checkbox',
            'data-ai-guide': 'quote.includeTax',
            checked: includeTax,
            onClick: () => { checkboxClicks++; },
            onChange: (e: React.ChangeEvent<HTMLInputElement>) => setIncludeTax(e.target.checked),
          }),
          React.createElement('span', { className: 'mist-switch-track' }),
          '含税报价',
        ),
        React.createElement('output', { 'data-testid': 'toggle-state' }, `${autoSync}:${includeTax}`),
      );
    }

    const container = render(React.createElement(ToggleForm));
    const switchBtn = container.querySelector<HTMLButtonElement>('[data-ai-guide="mail.autoSync"]')!;
    const checkbox = container.querySelector<HTMLInputElement>('[data-ai-guide="quote.includeTax"]')!;
    setBox(switchBtn, 120, 32, 40, 40);
    setBox(checkbox, 36, 22, 40, 96);

    const executor = new UiAgentExecutor({
      stepDelayMs: 0,
      waitTimeoutMs: 300,
      getRoot: () => container,
    });

    // 1) Turn switch ON (was false -> clicks once) & keep checkbox ON (already true -> 0 clicks, no accidental toggle-off)
    await act(async () => {
      executor.start([
        { target: 'mail.autoSync', title: '开启自动收件', tip: '开启开关', action: 'select', value: '开启' },
        { target: 'quote.includeTax', title: '勾选含税报价', tip: '保持勾选', action: 'fill', value: 'true' },
      ]);
      await flushMicrotasks(16);
    });
    expect(container.querySelector('[data-testid="toggle-state"]')?.textContent).toBe('true:true');
    expect(switchBtn.getAttribute('aria-checked')).toBe('true');
    expect(checkbox.checked).toBe(true);
    expect(switchClicks).toBe(1);
    expect(checkboxClicks).toBe(0);

    // 2) Setting switch ON again must NOT click and turn it off; setting checkbox OFF clicks once
    await act(async () => {
      executor.start([
        { target: 'mail.autoSync', title: '确认自动收件开启', tip: '避免反向误关', action: 'fill', value: 'true' },
        { target: 'quote.includeTax', title: '取消含税报价', tip: '关闭勾选', action: 'select', value: '关闭' },
      ]);
      await flushMicrotasks(16);
    });
    expect(container.querySelector('[data-testid="toggle-state"]')?.textContent).toBe('true:false');
    expect(switchClicks).toBe(1);
    expect(checkboxClicks).toBe(1);
    executor.stop();
  });

  it('W58 P0-1: blocks expanded CN/EN sensitive actions and data-ai-sensitive buttons while allowing benign dialog cancel/close buttons', async () => {
    const highRiskCases = [
      { target: 'vouchers.reverse', title: '冲回凭证', tip: '冲回当前凭证' },
      { target: 'invoices.red', title: '红冲发票', tip: '红冲发票' },
      { target: 'shipments.depart', title: '确认离港', tip: '标记离港' },
      { target: 'account.freeze', title: '冻结账户', tip: '冻结账户' },
      { target: 'plans.cancel_plan', title: '取消计划', tip: '取消出运计划' },
      { target: 'orders.cancel', title: '取消订单', tip: '取消销售订单' },
      { target: 'period.close', title: '月末结账', tip: '结账' },
      { target: 'receipts.writeoff', title: '核销收款', tip: '核销' },
      { target: 'stock.out', title: '登记出库', tip: '出库' },
      { target: 'claims.deduct', title: '登记扣款', tip: '扣款' },
      { target: 'token.revoke', title: 'Revoke key', tip: 'Revoke access' },
    ];
    for (const c of highRiskCases) {
      expect(isSensitiveActionTarget({ ...c, action: 'click' }), c.target).toBe(true);
    }

    // Standalone dialog dismiss buttons MUST NOT be false-positived
    const benignCases = [
      { target: 'dialog.cancel', title: '取消', tip: '关闭弹窗' },
      { target: 'modal.close', title: '关闭', tip: '关闭窗口' },
      { target: 'sheet.cancel', title: 'Cancel', tip: 'Dismiss' },
      { target: 'popover.close', title: 'Close', tip: 'Close drawer' },
    ];
    for (const c of benignCases) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.textContent = c.title;
      expect(isSensitiveElement(btn), c.title).toBe(false);
      expect(isSensitiveActionTarget({ ...c, action: 'click' }, btn), c.target).toBe(false);
    }

    // Generic ModuleEditorDialog primary button marked with data-ai-sensitive="true" MUST downgrade to confirm_gate
    const root = document.createElement('div');
    root.className = 'mist-root';
    let editorClicks = 0;
    const editorBtn = document.createElement('button');
    editorBtn.type = 'button';
    editorBtn.dataset.aiGuide = 'editor.primary';
    editorBtn.dataset.aiSensitive = 'true';
    editorBtn.textContent = '下一步执行';
    editorBtn.addEventListener('click', () => { editorClicks++; });
    setBox(editorBtn, 120, 36, 40, 40);
    root.append(editorBtn);
    document.body.append(root);

    expect(isSensitiveElement(editorBtn)).toBe(true);
    expect(isSensitiveActionTarget({ target: 'editor.primary', title: '下一步执行', tip: '继续', action: 'click' }, editorBtn)).toBe(true);

    const executor = new UiAgentExecutor({ stepDelayMs: 0, waitTimeoutMs: 300, getRoot: () => root });
    await act(async () => {
      executor.start([{ target: 'editor.primary', title: '下一步执行', tip: '继续', action: 'click' }]);
      await flushMicrotasks(10);
    });
    expect(editorClicks).toBe(0);
    expect(executor.getState().status).toBe('waiting_confirm');
    expect(executor.getState().safetyDowngraded).toBe(true);
    executor.stop();
  });

  it('W58 P0-2: locates and accurately toggles real Mist <Checkbox> (.mist-check with opacity:0 input)', async () => {
    let toggleCount = 0;
    function MistCheckboxForm() {
      const [urgent, setUrgent] = React.useState(false);
      const wrapRef = React.useRef<HTMLDivElement>(null);
      React.useLayoutEffect(() => {
        const label = wrapRef.current?.querySelector<HTMLElement>('.mist-check');
        const input = wrapRef.current?.querySelector<HTMLInputElement>('.mist-check input[type="checkbox"]');
        if (label) setBox(label, 120, 28, 40, 40);
        if (input) {
          input.style.opacity = '0';
          setBox(input, 1, 1, 40, 40);
        }
      }, []);
      return React.createElement(
        MistRoot,
        null,
        React.createElement(
          'div',
          { ref: wrapRef },
          React.createElement(Checkbox, {
            label: '加急出货',
            checked: urgent,
            onChange: (next: boolean) => {
              toggleCount++;
              setUrgent(next);
            },
          }),
          React.createElement('output', { 'data-testid': 'urgent-out' }, String(urgent)),
        ),
      );
    }

    const container = render(React.createElement(MistCheckboxForm));
    const executor = new UiAgentExecutor({
      stepDelayMs: 0,
      waitTimeoutMs: 300,
      getRoot: () => container.querySelector('.mist-root'),
    });

    await act(async () => {
      executor.start([
        { target: 'field:加急出货', title: '勾选加急出货', tip: '勾选', action: 'select', value: 'true' },
      ]);
      await flushMicrotasks(12);
    });
    expect(container.querySelector('[data-testid="urgent-out"]')?.textContent).toBe('true');
    expect(toggleCount).toBe(1);

    // Repeating desired true must NOT toggle it off
    await act(async () => {
      executor.start([
        { target: 'field:加急出货', title: '保持加急出货勾选', tip: '保持勾选', action: 'fill', value: '开启' },
      ]);
      await flushMicrotasks(12);
    });
    expect(container.querySelector('[data-testid="urgent-out"]')?.textContent).toBe('true');
    expect(toggleCount).toBe(1);

    // Uncheck cleanly
    await act(async () => {
      executor.start([
        { target: 'field:加急出货', title: '取消加急出货', tip: '取消勾选', action: 'select', value: 'false' },
      ]);
      await flushMicrotasks(12);
    });
    expect(container.querySelector('[data-testid="urgent-out"]')?.textContent).toBe('false');
    expect(toggleCount).toBe(2);
    executor.stop();
  });

  it('W58 P1-1: normalizes time/month/datetime-local inputs, rejects invalid temporal values, and pauses on unmatched combobox select', async () => {
    const base = new Date(2026, 4, 15); // 2026-05-15
    expect(normalizeTimeInputValue('9:5')).toBe('09:05');
    expect(normalizeTimeInputValue('下午 2 点 30 分')).toBe('14:30');
    expect(normalizeTimeInputValue('凌晨 12:15')).toBe('00:15');
    expect(normalizeTimeInputValue('12:15 am')).toBe('00:15');
    expect(normalizeTimeInputValue('上午 12:15')).toBe('12:15');
    expect(normalizeTimeInputValue('25:99')).toBeNull();

    expect(normalizeMonthInputValue('2026年5月')).toBe('2026-05');
    expect(normalizeMonthInputValue('2026/12')).toBe('2026-12');
    expect(normalizeMonthInputValue('2026-13')).toBeNull();

    expect(normalizeDateTimeLocalInputValue('2026年5月20日 14:30', base)).toBe('2026-05-20T14:30');
    expect(normalizeDateTimeLocalInputValue('明天 下午3点', base)).toBe('2026-05-16T15:00');
    expect(normalizeDateTimeLocalInputValue('invalid-datetime', base)).toBeNull();

    // Temporal inputs apply normalized values and reject invalid values without false success
    const timeInput = document.createElement('input');
    timeInput.type = 'time';
    const monthInput = document.createElement('input');
    monthInput.type = 'month';
    const dtInput = document.createElement('input');
    dtInput.type = 'datetime-local';
    document.body.append(timeInput, monthInput, dtInput);

    expect(setReactControlValue(timeInput, '下午 3 点 15 分')).toBe(true);
    expect(timeInput.value).toBe('15:15');
    expect(setReactControlValue(timeInput, 'not-a-time')).toBe(false);
    expect(timeInput.value).toBe('15:15');

    expect(setReactControlValue(monthInput, '2026年7月')).toBe(true);
    expect(monthInput.value).toBe('2026-07');
    expect(setReactControlValue(monthInput, '2026-99')).toBe(false);

    expect(setReactControlValue(dtInput, '2026/08/09 09:45')).toBe(true);
    expect(dtInput.value).toBe('2026-08-09T09:45');
    expect(setReactControlValue(dtInput, '2026-02-31 99:99')).toBe(false);

    // Wrapper around input[role="combobox"] resolves downward; unmatched action="select" pauses in waiting_confirm instead of false success
    function WrappedAutocompleteForm() {
      const [val, setVal] = React.useState('');
      const wrapRef = React.useRef<HTMLDivElement>(null);
      const inputRef = React.useRef<HTMLInputElement>(null);
      React.useLayoutEffect(() => {
        if (wrapRef.current) setBox(wrapRef.current, 200, 36, 40, 40);
        if (inputRef.current) setBox(inputRef.current, 200, 36, 40, 40);
      }, []);
      return React.createElement(
        MistRoot,
        null,
        React.createElement(
          'div',
          { ref: wrapRef, 'data-ai-guide': 'wrapped.fabric' },
          React.createElement(AutocompleteInput, {
            ref: inputRef,
            name: 'wrappedFabric',
            list: 'w58-wrapped-list',
            'data-ai-free-text': 'false',
            value: val,
            onChange: (e: React.ChangeEvent<HTMLInputElement>) => setVal(e.target.value),
          }),
        ),
        React.createElement(
          'datalist',
          { id: 'w58-wrapped-list' },
          React.createElement('option', { value: '32S 全棉汗布' }),
          React.createElement('option', { value: '40S 莫代尔平纹' }),
        ),
      );
    }

    const host = render(React.createElement(WrappedAutocompleteForm));
    const executor = new UiAgentExecutor({
      stepDelayMs: 0,
      waitTimeoutMs: 400,
      getRoot: () => host.querySelector('.mist-root'),
    });

    await act(async () => {
      executor.start([
        { target: 'wrapped.fabric', title: '选择面料', tip: '选择不存在的项', action: 'select', value: '不存在的化纤' },
      ]);
      await new Promise(resolve => setTimeout(resolve, 80));
    });
    expect(executor.getState().status).toBe('waiting_confirm');
    expect(executor.getState().statusText).toContain('未找到匹配选项');
    expect(executor.getState().statusText).toContain('32S 全棉汗布');
    executor.stop();
  });

  it('W75-Fix-A: catches implicit form submit buttons and expanded sensitive words, downgrades sensitive switch/combobox fills, and safely rejects file/password inputs', async () => {
    // 1) Implicit <form><button> (no explicit type attribute) is sensitive; standalone <button> outside <form> is not
    const form = document.createElement('form');
    const implicitSubmit = document.createElement('button');
    implicitSubmit.textContent = '继续';
    form.appendChild(implicitSubmit);
    const standaloneBtn = document.createElement('button');
    standaloneBtn.textContent = '继续';
    document.body.append(form, standaloneBtn);

    expect(isSensitiveElement(implicitSubmit)).toBe(true);
    expect(isSensitiveActionTarget({ target: 'step.next', title: '继续', tip: '继续', action: 'click' }, implicitSubmit)).toBe(true);
    expect(isSensitiveElement(standaloneBtn)).toBe(false);

    for (const label of ['确定', '执行', '核准', '签字', '结算', '转单', '下单', '结案', '解冻', '解除', '清空', '导入', '导出', '上传']) {
      expect(
        isSensitiveActionTarget({ target: 'action.btn', title: label, tip: label, action: 'click' }),
        `expected sensitive word ${label} to be blocked`,
      ).toBe(true);
    }

    // 2) Sensitive switch / custom combobox fill/select downgrades to confirm_gate without clicking
    let switchClicks = 0;
    let comboClicks = 0;
    function SensitiveControlsForm() {
      const switchRef = React.useRef<HTMLButtonElement>(null);
      const comboRef = React.useRef<HTMLButtonElement>(null);
      const fileWrapRef = React.useRef<HTMLDivElement>(null);
      const fileRef = React.useRef<HTMLInputElement>(null);
      React.useLayoutEffect(() => {
        if (switchRef.current) setBox(switchRef.current, 120, 32, 40, 40);
        if (comboRef.current) setBox(comboRef.current, 160, 36, 40, 96);
        if (fileWrapRef.current) setBox(fileWrapRef.current, 180, 36, 40, 156);
        if (fileRef.current) setBox(fileRef.current, 180, 36, 40, 156);
      }, []);
      return React.createElement(
        MistRoot,
        null,
        React.createElement(
          'button',
          {
            ref: switchRef,
            type: 'button',
            role: 'switch',
            'aria-checked': 'false',
            'data-ai-guide': 'account.freeze',
            onClick: () => { switchClicks++; },
          },
          '冻结账户',
        ),
        React.createElement(
          'button',
          {
            ref: comboRef,
            type: 'button',
            role: 'combobox',
            'aria-expanded': 'false',
            'data-ai-sensitive': 'true',
            'data-ai-guide': 'custom.sensitiveCombo',
            onClick: () => { comboClicks++; },
          },
          '选择方式',
        ),
        React.createElement(
          'div',
          { ref: fileWrapRef, 'data-ai-guide': 'upload.wrapped' },
          React.createElement('input', { ref: fileRef, type: 'file', name: 'attachment' }),
        ),
      );
    }

    const host = render(React.createElement(SensitiveControlsForm));
    const executor = new UiAgentExecutor({
      stepDelayMs: 0,
      waitTimeoutMs: 300,
      getRoot: () => host.querySelector('.mist-root'),
    });

    await act(async () => {
      executor.start([
        { target: 'account.freeze', title: '冻结账户', tip: '危险开关', action: 'fill', value: 'true' },
      ]);
      await flushMicrotasks(12);
    });
    expect(executor.getState().status).toBe('waiting_confirm');
    expect(executor.getState().safetyDowngraded).toBe(true);
    expect(switchClicks).toBe(0);

    await act(async () => {
      executor.start([
        { target: 'custom.sensitiveCombo', title: '选择', tip: '敏感下拉', action: 'select', value: 'A' },
      ]);
      await flushMicrotasks(12);
    });
    expect(executor.getState().status).toBe('waiting_confirm');
    expect(executor.getState().safetyDowngraded).toBe(true);
    expect(comboClicks).toBe(0);

    // 3) input[type="file"] and input[type="password"] return false cleanly without throwing InvalidStateError
    const fileInput = host.querySelector<HTMLInputElement>('input[type="file"]')!;
    const fileWrap = host.querySelector<HTMLElement>('[data-ai-guide="upload.wrapped"]')!;
    const passwordInput = document.createElement('input');
    passwordInput.type = 'password';
    document.body.appendChild(passwordInput);

    expect(() => setReactControlValue(fileInput, 'C:\\fakepath\\secret.pdf')).not.toThrow();
    expect(setReactControlValue(fileInput, 'C:\\fakepath\\secret.pdf')).toBe(false);
    expect(setReactControlValue(fileWrap, 'C:\\fakepath\\secret.pdf')).toBe(false);
    expect(setReactControlValue(passwordInput, 'hunter2')).toBe(false);
    expect(passwordInput.value).toBe('');

    await act(async () => {
      executor.start([
        { target: 'upload.wrapped', title: '附件', tip: '不可自动填文件', action: 'fill', value: 'secret.pdf' },
      ]);
      await flushMicrotasks(12);
    });
    expect(executor.getState().status).toBe('error');
    expect(executor.getState().errorMessage).toContain('upload.wrapped');
    executor.stop();
  });

  it('W78 S1: exempts read-only tabs, DateInput apply, and benign openers while blocking synced EN high-risk verbs and explicit data-ai-sensitive', () => {
    // 1) Synced EN high-risk verbs are strictly blocked
    for (const target of [
      'job.execute',
      'data.import',
      'ledger.export',
      'attachment.upload',
      'cache.clear',
      'contract.sign',
      'account.unfreeze',
      'order-import.submit',
    ]) {
      expect(
        isSensitiveActionTarget({ target, title: 'Proceed', tip: 'Proceed', action: 'click' }),
        `expected EN target ${target} to be blocked`,
      ).toBe(true);
    }

    // 2) Exact 6 false-positive cases (plus 批量导入 toolbar label) are allowed when not explicitly sensitive
    const execTab = document.createElement('button');
    execTab.type = 'button';
    execTab.setAttribute('role', 'tab');
    execTab.dataset.aiGuide = 'shipments.tab.list';
    execTab.textContent = '出运执行';
    expect(isSensitiveElement(execTab)).toBe(false);
    expect(isSensitiveActionTarget({ target: 'shipments.tab.list', title: '出运执行', tip: '切换', action: 'click' }, execTab)).toBe(false);

    const settleTab = document.createElement('button');
    settleTab.type = 'button';
    settleTab.setAttribute('role', 'tab');
    settleTab.dataset.aiGuide = 'finance.tab.settle';
    settleTab.textContent = '结算';
    expect(isSensitiveElement(settleTab)).toBe(false);
    expect(isSensitiveActionTarget({ target: 'finance.tab.settle', title: '结算', tip: '切换', action: 'click' }, settleTab)).toBe(false);

    const dateApply = document.createElement('button');
    dateApply.type = 'button';
    dateApply.setAttribute('data-date-apply', '');
    dateApply.textContent = '确定';
    expect(isSensitiveElement(dateApply)).toBe(false);
    expect(isSensitiveActionTarget({ target: 'date.apply', title: '确定', tip: '选日期', action: 'click' }, dateApply)).toBe(false);

    const openers: Array<[string, string, string]> = [
      ['dev-detail.order', '直接下单', '直接下单'],
      ['finance.voucher-export', '凭证导出', '凭证导出'],
      ['orders.bulk-import', '批量导入订单', '批量导入'],
      ['pricing.fabric.import-materials', '批量导入原料参考价', '批量导入原料参考价'],
      ['dev-detail.order', 'Place order directly', 'Place order directly'],
      ['finance.voucher-export', 'Voucher export', 'Export vouchers'],
      ['orders.bulk-import', 'Bulk import orders', 'Bulk import'],
      ['pricing.fabric.import-materials', 'Bulk import material reference prices', 'Import material reference prices'],
    ];
    for (const [guide, title, text] of openers) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.dataset.aiGuide = guide;
      btn.dataset.aiGuideLabel = title;
      btn.textContent = text;
      expect(isSensitiveElement(btn), `${guide} / ${title}`).toBe(false);
      expect(isSensitiveActionTarget({ target: guide, title, tip: '打开', action: 'click' }, btn), `${guide} action`).toBe(false);
      btn.setAttribute('data-ai-sensitive', 'true');
      expect(isSensitiveElement(btn), `${guide} explicit sensitive`).toBe(true);
      btn.removeAttribute('data-ai-sensitive');
      btn.type = 'submit';
      expect(isSensitiveElement(btn), `${guide} submit`).toBe(true);
    }

    // 3) Explicit data-ai-sensitive="true" or type="submit" ALWAYS overrides exemptions
    const sensitiveTab = document.createElement('button');
    sensitiveTab.type = 'button';
    sensitiveTab.setAttribute('role', 'tab');
    sensitiveTab.setAttribute('data-ai-sensitive', 'true');
    sensitiveTab.textContent = '结算';
    expect(isSensitiveElement(sensitiveTab)).toBe(true);
    expect(isSensitiveActionTarget({ target: 'finance.tab.settle', title: '结算', tip: '敏感', action: 'click' }, sensitiveTab)).toBe(true);

    const sensitiveDateApply = document.createElement('button');
    sensitiveDateApply.type = 'submit';
    sensitiveDateApply.setAttribute('data-date-apply', '');
    sensitiveDateApply.textContent = '确定';
    expect(isSensitiveElement(sensitiveDateApply)).toBe(true);
    expect(isSensitiveActionTarget({ target: 'date.apply', title: '确定', tip: '提交', action: 'click' }, sensitiveDateApply)).toBe(true);
  });

  it('W151 P1-10/11: self-cleans cleanupWaiters Set, pauses on unsaved guard dialog or stalled view change, fails cleanly when nav entry missing, escapes unmatched custom combobox, and blocks free-text in strict combobox with no options', async () => {
    // 1) cleanupWaiters Set 在多步运行结束后归零
    const root = document.createElement('div');
    root.className = 'mist-root';
    const input = document.createElement('input');
    input.name = 'plainNote';
    setBox(input, 160, 32, 20, 20);
    root.append(input);
    document.body.append(root);
    try {
      const executor = new UiAgentExecutor({ stepDelayMs: 0, waitTimeoutMs: 300, getRoot: () => root });
      await act(async () => {
        executor.start([
          { target: 'field:plainNote', title: '填写备注', tip: '填值', action: 'fill', value: 'A' },
          { target: 'field:plainNote', title: '修改备注', tip: '填值', action: 'fill', value: 'B' },
        ]);
        await new Promise(resolve => setTimeout(resolve, 40));
      });
      expect(executor.getState().status).toBe('completed');
      expect((executor as unknown as { cleanupWaiters: Set<() => void> }).cleanupWaiters.size).toBe(0);

      // 2) navigate 遇 useUnsavedGuard 未保存确认弹窗 -> 立即转为 waiting_confirm，不在旧页盲续跑
      const guardDialog = document.createElement('div');
      guardDialog.setAttribute('role', 'dialog');
      guardDialog.setAttribute('aria-modal', 'true');
      const guardTitle = document.createElement('h2');
      guardTitle.textContent = '离开此页面？';
      guardDialog.append(guardTitle);
      setBox(guardDialog, 320, 160, 100, 100);
      const navExec = new UiAgentExecutor({
        stepDelayMs: 0,
        waitTimeoutMs: 200,
        getRoot: () => root,
        onNavigate: () => {
          document.body.append(guardDialog);
        },
      });
      await act(async () => {
        navExec.start([
          { target: 'nav.crm', title: '客户管理', tip: '跳转', action: 'navigate', value: 'crm' },
          { target: 'field:plainNote', title: '旧页字段', tip: '不应被盲填', action: 'fill', value: 'STALE' },
        ]);
        await new Promise(resolve => setTimeout(resolve, 40));
      });
      expect(navExec.getState().status).toBe('waiting_confirm');
      expect(navExec.getState().statusText).toContain('未保存');
      expect(input.value).toBe('B');
      navExec.stop();
      guardDialog.remove();

      // 3) 无 onNavigate 降级且找不到导航入口 -> 明确报 error 停止而非静默继续
      const missingNavExec = new UiAgentExecutor({ stepDelayMs: 0, waitTimeoutMs: 80, getRoot: () => root });
      await act(async () => {
        missingNavExec.start([
          { target: 'nav.nonexistent-route', title: '不存在菜单', tip: '点击菜单', action: 'navigate' },
        ]);
        await new Promise(resolve => setTimeout(resolve, 140));
      });
      expect(missingNavExec.getState().status).toBe('error');
      expect(missingNavExec.getState().statusText).toContain('未找到目标导航入口');

      // 4) navigate 预取 nextStep 后复用结果，不重复等待第二次 waitTimeoutMs
      let waitCalls = 0;
      const origWait = (UiAgentExecutor.prototype as unknown as { waitForElement: (...args: unknown[]) => Promise<HTMLElement | null> }).waitForElement;
      const spyWait = vi.spyOn(UiAgentExecutor.prototype as unknown as { waitForElement: (...args: unknown[]) => Promise<HTMLElement | null> }, 'waitForElement').mockImplementation(function (this: UiAgentExecutor, ...args: unknown[]) {
        if (args[0] === 'field:plainNote') waitCalls += 1;
        return origWait.apply(this, args);
      });
      const reusePrevUrl = window.location.pathname + window.location.search;
      try {
        const reuseExec = new UiAgentExecutor({
          stepDelayMs: 0,
          waitTimeoutMs: 200,
          getRoot: () => root,
          onNavigate: (view) => {
            window.history.replaceState(null, '', `/?view=${encodeURIComponent(view)}`);
          },
        });
        await act(async () => {
          reuseExec.start([
            { target: 'nav.orders', title: '订单', tip: '跳转', action: 'navigate', value: 'orders' },
            { target: 'field:plainNote', title: '备注', tip: '填入', action: 'fill', value: 'REUSED' },
          ]);
          await new Promise(resolve => setTimeout(resolve, 60));
        });
        expect(reuseExec.getState().status).toBe('completed');
        expect(input.value).toBe('REUSED');
        expect(waitCalls).toBe(1);
      } finally {
        spyWait.mockRestore();
        window.history.replaceState(null, '', reusePrevUrl);
      }

      // 5) navigate 前后 URL ?view= 明确未变化 -> 转 waiting_confirm 暂停
      const prevUrl = window.location.pathname + window.location.search;
      window.history.replaceState(null, '', '/?view=orders');
      try {
        const stuckNavExec = new UiAgentExecutor({
          stepDelayMs: 0,
          waitTimeoutMs: 120,
          getRoot: () => root,
          onNavigate: () => { /* 模拟守卫拦截导致未切页 */ },
        });
        await act(async () => {
          stuckNavExec.start([
            { target: 'nav.crm', title: '客户', tip: '切到客户', action: 'navigate', value: 'crm' },
            { target: 'field:plainNote', title: '旧页字段', tip: '不应被改写', action: 'fill', value: 'BAD' },
          ]);
          await new Promise(resolve => setTimeout(resolve, 50));
        });
        expect(stuckNavExec.getState().status).toBe('waiting_confirm');
        expect(stuckNavExec.getState().statusText).toContain('未能自动切换');
        expect(input.value).toBe('REUSED');
        stuckNavExec.stop();
      } finally {
        window.history.replaceState(null, '', prevUrl);
      }

      // 6) 自定义 button[role="combobox"] 遇 unmatched 时派发 Escape 收起弹层
      const comboBtn = document.createElement('button');
      comboBtn.type = 'button';
      comboBtn.setAttribute('role', 'combobox');
      comboBtn.setAttribute('aria-expanded', 'false');
      comboBtn.setAttribute('aria-controls', 'w151-listbox');
      comboBtn.dataset.aiGuide = 'w151.combo';
      comboBtn.textContent = '请选择';
      setBox(comboBtn, 160, 32, 20, 80);
      const listbox = document.createElement('div');
      listbox.id = 'w151-listbox';
      listbox.setAttribute('role', 'listbox');
      const opt1 = document.createElement('div');
      opt1.setAttribute('role', 'option');
      opt1.textContent = '选项甲';
      setBox(opt1, 160, 28, 20, 120);
      listbox.append(opt1);
      setBox(listbox, 160, 60, 20, 116);
      let escaped = false;
      comboBtn.addEventListener('click', () => {
        comboBtn.setAttribute('aria-expanded', 'true');
        document.body.append(listbox);
      });
      comboBtn.addEventListener('keydown', (e: KeyboardEvent) => {
        if (e.key === 'Escape') {
          escaped = true;
          comboBtn.setAttribute('aria-expanded', 'false');
          listbox.remove();
        }
      });
      root.append(comboBtn);
      const comboExec = new UiAgentExecutor({ stepDelayMs: 0, waitTimeoutMs: 200, getRoot: () => root });
      await act(async () => {
        comboExec.start([
          { target: 'w151.combo', title: '选选项', tip: '选不存在项', action: 'select', value: '完全不存在' },
        ]);
        await new Promise(resolve => setTimeout(resolve, 60));
      });
      expect(comboExec.getState().status).toBe('waiting_confirm');
      expect(escaped).toBe(true);
      comboExec.stop();
      listbox.remove();

      // 7) 严格选择模式下完全无候选项 -> 转 waiting_confirm 而非强填自由文本；非严格模式仍允许自由输入
      const strictInput = document.createElement('input');
      strictInput.setAttribute('role', 'combobox');
      strictInput.setAttribute('data-strict', 'true');
      strictInput.name = 'strictCustomer';
      strictInput.value = '';
      setBox(strictInput, 180, 32, 20, 140);
      root.append(strictInput);
      const strictExec = new UiAgentExecutor({ stepDelayMs: 0, waitTimeoutMs: 200, getRoot: () => root });
      await act(async () => {
        strictExec.start([
          { target: 'field:strictCustomer', title: '选客户', tip: '无候选时应暂停', action: 'fill', value: '自由瞎填公司' },
        ]);
        await new Promise(resolve => setTimeout(resolve, 140));
      });
      expect(strictExec.getState().status).toBe('waiting_confirm');
      expect(strictInput.value).toBe('');
      strictExec.stop();

      const freeInput = document.createElement('input');
      freeInput.setAttribute('role', 'combobox');
      freeInput.name = 'freeRemark';
      freeInput.value = '';
      setBox(freeInput, 180, 32, 20, 180);
      root.append(freeInput);
      const freeExec = new UiAgentExecutor({ stepDelayMs: 0, waitTimeoutMs: 200, getRoot: () => root });
      await act(async () => {
        freeExec.start([
          { target: 'field:freeRemark', title: '自由输入', tip: '非严格允许自由文本', action: 'fill', value: '允许自由值' },
        ]);
        await new Promise(resolve => setTimeout(resolve, 80));
      });
      expect(freeExec.getState().status).toBe('completed');
      expect(freeInput.value).toBe('允许自由值');

      // 8) Red-team BLOCKER 1: 模态 Dialog 内自定义下拉无匹配 data-mist-owner 时严禁派发 Escape，改为点击按钮收起；有匹配 owner 时向 portal 弹层派发 Escape
      const modalNoOwner = document.createElement('div');
      modalNoOwner.id = 'dlg-no-owner';
      modalNoOwner.setAttribute('role', 'dialog');
      modalNoOwner.setAttribute('aria-modal', 'true');
      let modalEscaped = false;
      modalNoOwner.addEventListener('keydown', (e: KeyboardEvent) => {
        if (e.key === 'Escape') modalEscaped = true;
      });
      const innerCombo = document.createElement('button');
      innerCombo.type = 'button';
      innerCombo.setAttribute('role', 'combobox');
      innerCombo.setAttribute('aria-expanded', 'false');
      innerCombo.setAttribute('aria-controls', 'inner-lb-unowned');
      innerCombo.dataset.aiGuide = 'w151.modal-combo-unowned';
      innerCombo.textContent = '请选择';
      setBox(innerCombo, 160, 32, 40, 40);
      const unownedLb = document.createElement('div');
      unownedLb.id = 'inner-lb-unowned';
      unownedLb.setAttribute('role', 'listbox');
      const unownedOpt = document.createElement('div');
      unownedOpt.setAttribute('role', 'option');
      unownedOpt.textContent = '唯一候选';
      setBox(unownedOpt, 160, 28, 40, 80);
      unownedLb.append(unownedOpt);
      setBox(unownedLb, 160, 40, 40, 80);
      let toggleClicks = 0;
      innerCombo.addEventListener('click', () => {
        toggleClicks += 1;
        const expanded = innerCombo.getAttribute('aria-expanded') === 'true';
        innerCombo.setAttribute('aria-expanded', expanded ? 'false' : 'true');
        if (!expanded) document.body.append(unownedLb);
        else unownedLb.remove();
      });
      modalNoOwner.append(innerCombo);
      setBox(modalNoOwner, 320, 200, 20, 20);
      root.append(modalNoOwner);
      const unownedExec = new UiAgentExecutor({ stepDelayMs: 0, waitTimeoutMs: 160, getRoot: () => root });
      await act(async () => {
        unownedExec.start([{ target: 'w151.modal-combo-unowned', title: '选选项', tip: '未匹配', action: 'select', value: '不存在' }]);
        await new Promise(resolve => setTimeout(resolve, 60));
      });
      expect(unownedExec.getState().status).toBe('waiting_confirm');
      expect(modalEscaped).toBe(false);
      expect(toggleClicks).toBe(2);
      expect(innerCombo.getAttribute('aria-expanded')).toBe('false');
      unownedExec.stop();
      modalNoOwner.remove();
      unownedLb.remove();

      const modalOwned = document.createElement('div');
      modalOwned.id = 'dlg-owned';
      modalOwned.setAttribute('role', 'dialog');
      modalOwned.setAttribute('aria-modal', 'true');
      const ownedCombo = document.createElement('button');
      ownedCombo.type = 'button';
      ownedCombo.setAttribute('role', 'combobox');
      ownedCombo.setAttribute('aria-expanded', 'false');
      ownedCombo.setAttribute('aria-controls', 'inner-lb-owned');
      ownedCombo.dataset.aiGuide = 'w151.modal-combo-owned';
      ownedCombo.textContent = '请选择';
      setBox(ownedCombo, 160, 32, 40, 40);
      const ownedLb = document.createElement('div');
      ownedLb.id = 'inner-lb-owned';
      ownedLb.setAttribute('role', 'listbox');
      ownedLb.dataset.mistOwner = 'dlg-owned';
      const ownedOpt = document.createElement('div');
      ownedOpt.setAttribute('role', 'option');
      ownedOpt.textContent = '甲选项';
      setBox(ownedOpt, 160, 28, 40, 80);
      ownedLb.append(ownedOpt);
      setBox(ownedLb, 160, 40, 40, 80);
      let ownedPopupEscaped = false;
      ownedLb.addEventListener('keydown', (e: KeyboardEvent) => {
        if (e.key === 'Escape') {
          ownedPopupEscaped = true;
          ownedCombo.setAttribute('aria-expanded', 'false');
          ownedLb.remove();
        }
      });
      ownedCombo.addEventListener('click', () => {
        ownedCombo.setAttribute('aria-expanded', 'true');
        document.body.append(ownedLb);
      });
      modalOwned.append(ownedCombo);
      setBox(modalOwned, 320, 200, 20, 20);
      root.append(modalOwned);
      const ownedExec = new UiAgentExecutor({ stepDelayMs: 0, waitTimeoutMs: 160, getRoot: () => root });
      await act(async () => {
        ownedExec.start([{ target: 'w151.modal-combo-owned', title: '选选项', tip: '未匹配', action: 'select', value: '不存在' }]);
        await new Promise(resolve => setTimeout(resolve, 60));
      });
      expect(ownedExec.getState().status).toBe('waiting_confirm');
      expect(ownedPopupEscaped).toBe(true);
      ownedExec.stop();
      modalOwned.remove();
      ownedLb.remove();

      // 9) Red-team BLOCKER 2: 搜索型 action=select 允许输入触发候选；显式 data-strict 不被截断的 data-ai-guide-options 抢跑拦截
      const searchCombo = document.createElement('input');
      searchCombo.setAttribute('role', 'combobox');
      searchCombo.setAttribute('aria-controls', 'w151-search-lb');
      searchCombo.name = 'searchCustomer';
      setBox(searchCombo, 180, 32, 20, 220);
      const searchLb = document.createElement('div');
      searchLb.id = 'w151-search-lb';
      searchLb.setAttribute('role', 'listbox');
      let searchChosen = '';
      searchCombo.addEventListener('input', () => {
        if (searchCombo.value.includes('极光') && !searchLb.isConnected) {
          const opt = document.createElement('div');
          opt.setAttribute('role', 'option');
          opt.textContent = '极光纺织有限公司';
          setBox(opt, 180, 28, 20, 260);
          opt.addEventListener('click', () => {
            searchChosen = '极光纺织有限公司';
            searchCombo.value = searchChosen;
            searchLb.remove();
          });
          searchLb.append(opt);
          setBox(searchLb, 180, 40, 20, 260);
          document.body.append(searchLb);
        }
      });
      root.append(searchCombo);
      const searchExec = new UiAgentExecutor({ stepDelayMs: 0, waitTimeoutMs: 200, getRoot: () => root });
      await act(async () => {
        searchExec.start([{ target: 'field:searchCustomer', title: '搜客户', tip: '输入后点选', action: 'select', value: '极光纺织' }]);
        await new Promise(resolve => setTimeout(resolve, 80));
      });
      expect(searchExec.getState().status).toBe('completed');
      expect(searchChosen).toBe('极光纺织有限公司');
      searchCombo.remove();
      searchLb.remove();

      const truncStrict = document.createElement('input');
      truncStrict.setAttribute('role', 'combobox');
      truncStrict.setAttribute('data-strict', 'true');
      truncStrict.setAttribute('aria-controls', 'w151-trunc-lb');
      truncStrict.dataset.aiGuideOptions = JSON.stringify(['项1', '项2']);
      truncStrict.name = 'truncStrictField';
      setBox(truncStrict, 180, 32, 20, 260);
      const truncLb = document.createElement('div');
      truncLb.id = 'w151-trunc-lb';
      truncLb.setAttribute('role', 'listbox');
      let truncChosen = '';
      truncStrict.addEventListener('focus', () => {
        setTimeout(() => {
          const opt = document.createElement('div');
          opt.setAttribute('role', 'option');
          opt.textContent = '第15项真实选项';
          setBox(opt, 180, 28, 20, 300);
          opt.addEventListener('click', () => {
            truncChosen = '第15项真实选项';
            truncLb.remove();
          });
          truncLb.append(opt);
          setBox(truncLb, 180, 40, 20, 300);
          document.body.append(truncLb);
        }, 15);
      });
      root.append(truncStrict);
      const truncExec = new UiAgentExecutor({ stepDelayMs: 0, waitTimeoutMs: 200, getRoot: () => root });
      await act(async () => {
        truncExec.start([{ target: 'field:truncStrictField', title: '选第15项', tip: '优先真实DOM', action: 'select', value: '第15项真实选项' }]);
        await new Promise(resolve => setTimeout(resolve, 140));
      });
      expect(truncExec.getState().status).toBe('completed');
      expect(truncChosen).toBe('第15项真实选项');
      truncStrict.remove();
      truncLb.remove();

      // 10) Red-team BLOCKER 3 + SHOULD_FIX 2/3: prefetchedNext 失效时回退 waitForElement；普通弹窗正文含「未保存」不误判；home->cockpit 别名不误判
      const bodyMentionDialog = document.createElement('div');
      bodyMentionDialog.setAttribute('role', 'dialog');
      bodyMentionDialog.setAttribute('aria-modal', 'true');
      const okTitle = document.createElement('h2');
      okTitle.textContent = '订单详情';
      const bodyP = document.createElement('p');
      bodyP.textContent = '这里有备注说明未保存草稿如何处理';
      bodyMentionDialog.append(okTitle, bodyP);
      setBox(bodyMentionDialog, 320, 160, 100, 100);
      document.body.append(bodyMentionDialog);
      const aliasPrevUrl = window.location.pathname + window.location.search;
      window.history.replaceState(null, '', '/?view=cockpit');
      try {
        const aliasExec = new UiAgentExecutor({
          stepDelayMs: 0,
          waitTimeoutMs: 120,
          getRoot: () => root,
          onNavigate: () => {},
        });
        await act(async () => {
          aliasExec.start([
            { target: 'nav.home', title: '回首页', tip: '别名等价', action: 'navigate', value: 'home' },
            { target: 'field:plainNote', title: '填备注', tip: '应正常继续', action: 'fill', value: 'ALIAS_OK' },
          ]);
          await new Promise(resolve => setTimeout(resolve, 60));
        });
        expect(aliasExec.getState().status).toBe('completed');
        expect(input.value).toBe('ALIAS_OK');
      } finally {
        bodyMentionDialog.remove();
        window.history.replaceState(null, '', aliasPrevUrl);
      }

      // prefetchedNext 元素在预取返回后、下一步消费前的 delay 期间变为 detached -> 确定性回退 waitForElement
      let staleWaitCalls = 0;
      const origWait2 = (UiAgentExecutor.prototype as unknown as { waitForElement: (...args: unknown[]) => Promise<HTMLElement | null> }).waitForElement;
      const spyWait2 = vi.spyOn(UiAgentExecutor.prototype as unknown as { waitForElement: (...args: unknown[]) => Promise<HTMLElement | null> }, 'waitForElement').mockImplementation(function (this: UiAgentExecutor, ...args: unknown[]) {
        if (args[0] === 'field:plainNote') {
          staleWaitCalls += 1;
          const resultPromise = origWait2.apply(this, args);
          if (staleWaitCalls === 1) {
            return resultPromise.then(el => {
              // 模拟预取完成后立即发生路由重渲染：旧节点被卸载、挂载新节点
              el?.remove();
              const fresh = document.createElement('input');
              fresh.name = 'plainNote';
              setBox(fresh, 160, 32, 20, 20);
              root.append(fresh);
              return el;
            });
          }
          return resultPromise;
        }
        return origWait2.apply(this, args);
      });
      const stalePrevUrl = window.location.pathname + window.location.search;
      try {
        const staleExec = new UiAgentExecutor({
          stepDelayMs: 0,
          waitTimeoutMs: 160,
          getRoot: () => root,
          onNavigate: (view) => {
            window.history.replaceState(null, '', `/?view=${encodeURIComponent(view)}`);
          },
        });
        await act(async () => {
          staleExec.start([
            { target: 'nav.orders', title: '订单', tip: '切页', action: 'navigate', value: 'orders' },
            { target: 'field:plainNote', title: '填新节点', tip: '回退重找', action: 'fill', value: 'FRESH_NODE' },
          ]);
          await new Promise(resolve => setTimeout(resolve, 120));
        });
        expect(staleWaitCalls).toBe(2);
        expect(root.querySelector<HTMLInputElement>('input[name="plainNote"]')?.value).toBe('FRESH_NODE');
      } finally {
        spyWait2.mockRestore();
        window.history.replaceState(null, '', stalePrevUrl);
      }

      // 11) 根 URL `/`（无 ?view=）切页静默失败时按默认 cockpit 对比并暂停，切向 home/cockpit 不误报
      const rootUrlPrev = window.location.pathname + window.location.search;
      window.history.replaceState(null, '', '/');
      try {
        const plainField = root.querySelector<HTMLInputElement>('input[name="plainNote"]');
        if (plainField) plainField.value = 'KEEP_ROOT';
        const stuckRootExec = new UiAgentExecutor({
          stepDelayMs: 0,
          waitTimeoutMs: 120,
          getRoot: () => root,
          onNavigate: () => { /* 模拟根路径切页静默未生效 */ },
        });
        await act(async () => {
          stuckRootExec.start([
            { target: 'nav.crm', title: '客户', tip: '切到客户', action: 'navigate', value: 'crm' },
            { target: 'field:plainNote', title: '旧页字段', tip: '不应改写', action: 'fill', value: 'BAD_ROOT' },
          ]);
          await new Promise(resolve => setTimeout(resolve, 50));
        });
        expect(stuckRootExec.getState().status).toBe('waiting_confirm');
        expect(stuckRootExec.getState().statusText).toContain('未能自动切换');
        expect(root.querySelector<HTMLInputElement>('input[name="plainNote"]')?.value).toBe('KEEP_ROOT');
        stuckRootExec.stop();

        const rootHomeExec = new UiAgentExecutor({
          stepDelayMs: 0,
          waitTimeoutMs: 120,
          getRoot: () => root,
          onNavigate: () => {},
        });
        await act(async () => {
          rootHomeExec.start([
            { target: 'nav.home', title: '回首页', tip: '根路径等价 cockpit', action: 'navigate', value: 'home' },
            { target: 'field:plainNote', title: '首页字段', tip: '应正常继续', action: 'fill', value: 'ROOT_HOME_OK' },
          ]);
          await new Promise(resolve => setTimeout(resolve, 60));
        });
        expect(rootHomeExec.getState().status).toBe('completed');
        expect(root.querySelector<HTMLInputElement>('input[name="plainNote"]')?.value).toBe('ROOT_HOME_OK');
      } finally {
        window.history.replaceState(null, '', rootUrlPrev);
      }
    } finally {
      root.remove();
    }
  });

  it('W76 P1-11: findComboboxOptions ignores static .mist-mail-list[role="listbox"] rows and matches floating fixed/absolute menus', () => {
    const trigger = document.createElement('button');
    trigger.type = 'button';
    trigger.setAttribute('role', 'combobox');
    document.body.append(trigger);

    // 1) Static .mist-mail-list[role="listbox"] with [role="option"] buttons (even inside a fixed modal)
    const fixedModal = document.createElement('div');
    fixedModal.style.position = 'fixed';
    const mailList = document.createElement('div');
    mailList.className = 'mist-mail-list';
    mailList.setAttribute('role', 'listbox');
    mailList.style.position = 'static';
    const mailRow = document.createElement('button');
    mailRow.type = 'button';
    mailRow.setAttribute('role', 'option');
    mailRow.textContent = '订单跟进邮件';
    let mailRowClicked = 0;
    mailRow.addEventListener('click', () => { mailRowClicked += 1; });
    mailList.append(mailRow);
    fixedModal.append(mailList);
    document.body.append(fixedModal);

    // 2) Bare [role="option"] in static container
    const staticWrap = document.createElement('div');
    staticWrap.style.position = 'static';
    const bareStaticOpt = document.createElement('div');
    bareStaticOpt.setAttribute('role', 'option');
    bareStaticOpt.textContent = '静态项';
    staticWrap.append(bareStaticOpt);
    document.body.append(staticWrap);

    // Neither static listbox option nor bare static option may be picked
    expect(findComboboxOptions(trigger)).toEqual([]);
    expect(setReactControlValue(trigger, '订单跟进邮件')).toBe(false);
    expect(mailRowClicked).toBe(0);

    // 3) Floating position: fixed listbox matches
    const fixedMenu = document.createElement('div');
    fixedMenu.setAttribute('role', 'listbox');
    fixedMenu.style.position = 'fixed';
    const fixedOpt = document.createElement('div');
    fixedOpt.setAttribute('role', 'option');
    fixedOpt.textContent = '固定浮层选项';
    fixedMenu.append(fixedOpt);
    document.body.append(fixedMenu);
    expect(findComboboxOptions(trigger)).toEqual([fixedOpt]);
    fixedMenu.remove();

    // 4) Floating position: absolute listbox matches
    const absMenu = document.createElement('div');
    absMenu.setAttribute('role', 'listbox');
    absMenu.style.position = 'absolute';
    const absOpt = document.createElement('div');
    absOpt.setAttribute('role', 'option');
    absOpt.textContent = '绝对浮层选项';
    absMenu.append(absOpt);
    document.body.append(absMenu);
    expect(findComboboxOptions(trigger)).toEqual([absOpt]);
    absMenu.remove();

    // 5) Floating Mist dropdown class matches even without computed position in jsdom
    const mistMenu = document.createElement('div');
    mistMenu.className = 'mist-menu mist-select-menu';
    mistMenu.setAttribute('role', 'listbox');
    const mistOpt = document.createElement('div');
    mistOpt.setAttribute('role', 'option');
    mistOpt.textContent = '下拉选项';
    mistMenu.append(mistOpt);
    document.body.append(mistMenu);
    expect(findComboboxOptions(trigger)).toEqual([mistOpt]);
    mistMenu.remove();

    // 6) Guide card / agent bar floating listboxes remain excluded
    const guideCard = document.createElement('div');
    guideCard.className = 'mist-guide-card';
    const guideMenu = document.createElement('div');
    guideMenu.setAttribute('role', 'listbox');
    guideMenu.style.position = 'fixed';
    const guideOpt = document.createElement('div');
    guideOpt.setAttribute('role', 'option');
    guideOpt.textContent = '引导浮层选项';
    guideMenu.append(guideOpt);
    guideCard.append(guideMenu);
    document.body.append(guideCard);
    expect(findComboboxOptions(trigger)).toEqual([]);
    guideCard.remove();

    // 7) Bare [role="option"] inside a non-dropdown fixed .mist-dialog / [role="dialog"] / .mist-drawer must NOT match
    const plainDialog = document.createElement('div');
    plainDialog.className = 'mist-dialog';
    plainDialog.setAttribute('role', 'dialog');
    plainDialog.style.position = 'fixed';
    const dialogRowOpt = document.createElement('div');
    dialogRowOpt.setAttribute('role', 'option');
    dialogRowOpt.textContent = '对话框内裸选项';
    plainDialog.append(dialogRowOpt);
    document.body.append(plainDialog);
    expect(findComboboxOptions(trigger)).toEqual([]);
    // A real floating dropdown portal inside the dialog STILL matches
    const innerDrop = document.createElement('div');
    innerDrop.className = 'mist-menu mist-select-menu';
    innerDrop.style.position = 'fixed';
    const innerDropOpt = document.createElement('div');
    innerDropOpt.setAttribute('role', 'option');
    innerDropOpt.textContent = '对话框内真下拉选项';
    innerDrop.append(innerDropOpt);
    plainDialog.append(innerDrop);
    expect(findComboboxOptions(trigger)).toEqual([innerDropOpt]);
    plainDialog.remove();
  });

  it('W173 P1-3 & P1-4: pauses on unavailable click/nav/combobox/select, restores prevValue on unmatched/cancelled input combobox, and closes unmatched custom combobox', async () => {
    const states: UiAgentExecutionState[] = [];
    const makeExec = (stepDelayMs = 0, waitTimeoutMs = 100) => new UiAgentExecutor({
      stepDelayMs,
      waitTimeoutMs,
      getRoot: () => document.body,
      onStateChange: s => states.push(s),
    });

    // 1) P1-3a: disabled click target emits waiting_confirm instead of clicking or completing
    const disabledBtn = document.createElement('button');
    disabledBtn.dataset.aiGuide = 'w173.disabled-btn';
    disabledBtn.disabled = true;
    disabledBtn.textContent = '下一步';
    setBox(disabledBtn);
    let disabledClicks = 0;
    disabledBtn.addEventListener('click', () => { disabledClicks += 1; });
    document.body.append(disabledBtn);

    const execClick = makeExec();
    const clickRun = execClick.start([{ target: 'w173.disabled-btn', title: '点击下一步', tip: '', action: 'click' }]);
    await new Promise(r => setTimeout(r, 20));
    expect(states[states.length - 1]?.status).toBe('waiting_confirm');
    expect(disabledClicks).toBe(0);
    execClick.stop();
    await clickRun;
    disabledBtn.remove();

    // 2) P1-3b: disabled navEl fallback in navigate emits waiting_confirm instead of clicking
    states.length = 0;
    const disabledNav = document.createElement('button');
    disabledNav.dataset.aiGuide = 'nav.w173-disabled';
    disabledNav.setAttribute('aria-disabled', 'true');
    disabledNav.textContent = '报关';
    setBox(disabledNav);
    let navClicks = 0;
    disabledNav.addEventListener('click', () => { navClicks += 1; });
    document.body.append(disabledNav);

    const execNav = makeExec();
    const navRun = execNav.start([{ target: 'nav.w173-disabled', title: '前往报关', tip: '', action: 'navigate' }]);
    await new Promise(r => setTimeout(r, 20));
    expect(states[states.length - 1]?.status).toBe('waiting_confirm');
    expect(navClicks).toBe(0);
    execNav.stop();
    await navRun;
    disabledNav.remove();

    // 3) P1-3c: aria-disabled custom button combobox returns unavailable message (not unmatched)
    states.length = 0;
    const disabledCombo = document.createElement('button');
    disabledCombo.dataset.aiGuide = 'w173.disabled-combo';
    disabledCombo.setAttribute('role', 'combobox');
    disabledCombo.setAttribute('aria-disabled', 'true');
    setBox(disabledCombo);
    document.body.append(disabledCombo);

    const execCombo = makeExec();
    const comboRun = execCombo.start([{ target: 'w173.disabled-combo', title: '选择', tip: '', action: 'select', value: 'USD' }]);
    await new Promise(r => setTimeout(r, 20));
    const comboSnap = states[states.length - 1];
    expect(comboSnap?.status).toBe('waiting_confirm');
    expect(comboSnap?.statusText).toContain('不可编辑');
    execCombo.stop();
    await comboRun;
    disabledCombo.remove();

    // 4) P1-3d: HTMLSelectElement with aria-disabled="true" emits waiting_confirm
    states.length = 0;
    const ariaDisabledSel = document.createElement('select');
    ariaDisabledSel.dataset.aiGuide = 'w173.aria-select';
    ariaDisabledSel.setAttribute('aria-disabled', 'true');
    const opt = document.createElement('option');
    opt.value = 'USD';
    opt.textContent = 'USD';
    ariaDisabledSel.append(opt);
    setBox(ariaDisabledSel);
    document.body.append(ariaDisabledSel);

    const execSel = makeExec();
    const selRun = execSel.start([{ target: 'w173.aria-select', title: '币种', tip: '', action: 'select', value: 'USD' }]);
    await new Promise(r => setTimeout(r, 20));
    expect(states[states.length - 1]?.status).toBe('waiting_confirm');
    expect(states[states.length - 1]?.statusText).toContain('不可编辑');
    execSel.stop();
    await selRun;
    ariaDisabledSel.remove();

    // 5) P1-4a: fillInputCombobox restores prevValue when action === 'select' ends unmatched
    states.length = 0;
    const inputCombo = document.createElement('input');
    inputCombo.dataset.aiGuide = 'w173.input-combo';
    inputCombo.setAttribute('role', 'combobox');
    inputCombo.value = '原有有效客户';
    setBox(inputCombo);
    document.body.append(inputCombo);

    const execUnmatched = makeExec(0, 80);
    const unmatchedRun = execUnmatched.start([
      { target: 'w173.input-combo', title: '客户', tip: '', action: 'select', value: '不存在客户' },
    ]);
    await new Promise(r => setTimeout(r, 30));
    expect(states[states.length - 1]?.status).toBe('waiting_confirm');
    expect(inputCombo.value).toBe('原有有效客户');
    execUnmatched.stop();
    await unmatchedRun;

    // 6) P1-4b: fillInputCombobox restores prevValue and fires input/change deterministically when stopped mid-typing
    const restoreEvents: Array<{ type: string; value: string }> = [];
    let execCancel: UiAgentExecutor | null = null;
    let stoppedMidTyping = false;
    let resolveStopped!: () => void;
    const stoppedPromise = new Promise<void>(resolve => { resolveStopped = resolve; });
    const onCancelTestInput = () => {
      restoreEvents.push({ type: 'input', value: inputCombo.value });
      if (!stoppedMidTyping && inputCombo.value !== '原有有效客户') {
        stoppedMidTyping = true;
        execCancel?.stop();
        // Wait for typeTextVisibly to unwind and restorePrevValue to run synchronously after isCancelled check
        resolveStopped();
      }
    };
    const onCancelTestChange = () => {
      restoreEvents.push({ type: 'change', value: inputCombo.value });
    };
    inputCombo.addEventListener('input', onCancelTestInput);
    inputCombo.addEventListener('change', onCancelTestChange);
    execCancel = makeExec(20, 120);
    execCancel.start([
      { target: 'w173.input-combo', title: '客户', tip: '', action: 'fill', value: '新输入的一段很长客户名称测试' },
    ]);
    await stoppedPromise;
    await flushMicrotasks(8);
    await new Promise(r => setTimeout(r, 30));
    inputCombo.removeEventListener('input', onCancelTestInput);
    inputCombo.removeEventListener('change', onCancelTestChange);
    expect(stoppedMidTyping).toBe(true);
    expect(inputCombo.value).toBe('原有有效客户');
    expect(restoreEvents.some(e => e.type === 'input' && e.value === '原有有效客户')).toBe(true);
    expect(restoreEvents.some(e => e.type === 'change' && e.value === '原有有效客户')).toBe(true);
    inputCombo.remove();

    // 7) W173 R2/R3 BLOCKER-1 & SHOULD_FIX-1: real AutocompleteInput (with list + <datalist>) inside modal dialog.
    // Case 7a verifies initial options unmatched early return closes the opened listbox (:1557).
    // Case 7b verifies typing opens [role="listbox"], ambiguous result restores prevValue (firing input/change),
    // closes dropdown cleanly via blur, never closes outer Dialog, and never leaks Escape to window.
    let dialogOpen = true;
    let windowEscCount = 0;
    const onWindowKeyCapture = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        windowEscCount += 1;
        if (dialogOpen) dialogOpen = false;
      }
    };
    window.addEventListener('keydown', onWindowKeyCapture, true);
    let sawListbox = false;
    const lbObserver = new MutationObserver(() => {
      if (document.querySelector('[role="listbox"]')) sawListbox = true;
    });
    lbObserver.observe(document.body, { childList: true, subtree: true });

    const acEvents: Array<{ type: string; value: string }> = [];
    function DialogAutocompleteHarness({ initialValue, listId }: { initialValue: string; listId: string }) {
      const [val, setVal] = React.useState(initialValue);
      const wrapRef = React.useRef<HTMLDivElement>(null);
      React.useLayoutEffect(() => {
        const input = wrapRef.current?.querySelector<HTMLInputElement>('input');
        if (input) setBox(input);
      });
      return React.createElement(
        MistRoot,
        null,
        React.createElement(
          'div',
          { ref: wrapRef, id: 'w173-ac-dialog', role: 'dialog', 'aria-modal': 'true' },
          React.createElement(AutocompleteInput, {
            'data-ai-guide': 'w173.ac-input',
            list: listId,
            'data-ai-free-text': 'false',
            value: val,
            onChange: e => {
              acEvents.push({ type: 'change', value: e.target.value });
              setVal(e.target.value);
            },
            onInput: e => {
              acEvents.push({ type: 'input', value: (e.currentTarget as HTMLInputElement).value });
            },
          }),
          React.createElement(
            'datalist',
            { id: listId },
            React.createElement('option', { value: '华东客户' }),
            React.createElement('option', { value: '华南客户' }),
          ),
        ),
      );
    }

    // 7a) initialValue='华东客户' matches datalist on focus -> listbox opens -> unmatched early return closes it
    sawListbox = false;
    acEvents.length = 0;
    states.length = 0;
    const acStrictHost = render(React.createElement(DialogAutocompleteHarness, { initialValue: '华东客户', listId: 'w173-dlg-strict' }));
    const acStrictInput = acStrictHost.querySelector<HTMLInputElement>('input[data-ai-guide="w173.ac-input"]')!;
    const execAcStrict = new UiAgentExecutor({
      stepDelayMs: 0,
      waitTimeoutMs: 80,
      getRoot: () => acStrictHost,
      onStateChange: s => states.push(s),
    });
    execAcStrict.start([
      { target: 'w173.ac-input', title: '客户', tip: '', action: 'select', value: '完全不存在的客户' },
    ]);
    await act(async () => {
      await new Promise(r => setTimeout(r, 40));
    });
    await flushMicrotasks();
    if (document.querySelector('[role="listbox"]')) sawListbox = true;
    expect(sawListbox).toBe(true);
    expect(states[states.length - 1]?.status).toBe('waiting_confirm');
    expect(acStrictInput.value).toBe('华东客户');
    expect(acStrictInput.getAttribute('aria-expanded')).toBe('false');
    expect(document.querySelector('[role="listbox"]')).toBeNull();
    expect(dialogOpen).toBe(true);
    expect(windowEscCount).toBe(0);
    execAcStrict.stop();
    cleanups.pop()?.();

    // 7b) initialValue='原有客户' has 0 focus matches -> typing '华' opens [role="listbox"] with 2 options -> ambiguous rollback restores '原有客户' + fires input/change + closes listbox
    sawListbox = false;
    acEvents.length = 0;
    states.length = 0;
    const acHost = render(React.createElement(DialogAutocompleteHarness, { initialValue: '原有客户', listId: 'w173-dlg-customers' }));
    const acInput = acHost.querySelector<HTMLInputElement>('input[data-ai-guide="w173.ac-input"]')!;
    const execAc = new UiAgentExecutor({
      stepDelayMs: 0,
      waitTimeoutMs: 80,
      getRoot: () => acHost,
      onStateChange: s => states.push(s),
    });
    execAc.start([
      { target: 'w173.ac-input', title: '客户', tip: '', action: 'select', value: '华' },
    ]);
    await act(async () => {
      await new Promise(r => setTimeout(r, 40));
    });
    await flushMicrotasks();
    lbObserver.disconnect();
    window.removeEventListener('keydown', onWindowKeyCapture, true);
    expect(sawListbox).toBe(true);
    expect(states[states.length - 1]?.status).toBe('waiting_confirm');
    expect(acInput.value).toBe('原有客户');
    expect(acEvents[acEvents.length - 1]?.value).toBe('原有客户');
    expect(acEvents.some(e => e.type === 'input' && e.value === '原有客户')).toBe(true);
    expect(acEvents.some(e => e.type === 'change' && e.value === '原有客户')).toBe(true);
    expect(acInput.getAttribute('aria-expanded')).toBe('false');
    expect(document.querySelector('[role="listbox"]')).toBeNull();
    expect(dialogOpen).toBe(true);
    expect(windowEscCount).toBe(0);
    execAc.stop();
    cleanups.pop()?.();

    // 8) P1-4c: setReactControlValue closes expanded custom combobox when no option matches
    const plainCombo = document.createElement('button');
    plainCombo.setAttribute('role', 'combobox');
    plainCombo.setAttribute('aria-expanded', 'false');
    const popup = document.createElement('div');
    popup.setAttribute('role', 'listbox');
    popup.style.position = 'fixed';
    const popupOpt = document.createElement('div');
    popupOpt.setAttribute('role', 'option');
    popupOpt.textContent = '仅此一项';
    popup.append(popupOpt);
    let escaped = 0;
    popup.addEventListener('keydown', e => { if (e.key === 'Escape') escaped += 1; });
    plainCombo.addEventListener('click', () => {
      plainCombo.setAttribute('aria-expanded', 'true');
      document.body.append(popup);
    });
    document.body.append(plainCombo);
    expect(setReactControlValue(plainCombo, '完全不匹配')).toBe(false);
    expect(escaped).toBeGreaterThan(0);
    popup.remove();
    plainCombo.remove();

    // 9) Red Team [P1-2]: <Dropdown aria-haspopup="menu"> trigger selects matching menuitemradio cleanly
    const menuTrigger = document.createElement('button');
    menuTrigger.type = 'button';
    menuTrigger.setAttribute('aria-haspopup', 'menu');
    menuTrigger.setAttribute('aria-expanded', 'false');
    menuTrigger.setAttribute('data-ai-guide', 'filter.status');
    setBox(menuTrigger, 140, 34, 40, 40);
    const menuPopup = document.createElement('div');
    menuPopup.setAttribute('role', 'menu');
    menuPopup.style.position = 'fixed';
    setBox(menuPopup, 160, 90, 40, 78);
    let chosenStatus = '';
    const itemDraft = document.createElement('button');
    itemDraft.type = 'button';
    itemDraft.setAttribute('role', 'menuitemradio');
    itemDraft.textContent = '待审核';
    setBox(itemDraft, 150, 32, 42, 82);
    itemDraft.addEventListener('click', () => {
      chosenStatus = 'pending';
      menuTrigger.setAttribute('aria-expanded', 'false');
      menuPopup.remove();
    });
    menuPopup.append(itemDraft);
    menuTrigger.addEventListener('click', () => {
      menuTrigger.setAttribute('aria-expanded', 'true');
      document.body.append(menuPopup);
    });
    document.body.append(menuTrigger);
    expect(setReactControlValue(menuTrigger, '待审核')).toBe(true);
    expect(chosenStatus).toBe('pending');
    menuPopup.remove();
    menuTrigger.remove();
  });

  it('W174: treats unified view aliases (including cost-accounting, finance, documents, tools, settings) as equivalent during navigate checks', async () => {
    const prevUrl = window.location.pathname + window.location.search;
    const root = document.createElement('div');
    document.body.append(root);
    const input = document.createElement('input');
    input.name = 'plainNote';
    setBox(input, 160, 32, 20, 20);
    root.append(input);
    const pairs: Array<[string, string]> = [
      ['/?view=bom', 'cost-accounting'],
      ['/?view=document-center', 'documents'],
      ['/?view=business-tools', 'tools'],
      ['/?view=payment-vouchers', 'finance'],
      ['/?view=company-settings', 'settings'],
    ];
    try {
      for (const [url, targetView] of pairs) {
        input.value = '';
        window.history.replaceState(null, '', url);
        const exec = new UiAgentExecutor({
          stepDelayMs: 0,
          waitTimeoutMs: 120,
          getRoot: () => root,
          onNavigate: () => {},
        });
        await act(async () => {
          exec.start([
            { target: `nav.${targetView}`, title: '跳转', tip: '别名等价', action: 'navigate', value: targetView },
            { target: 'field:plainNote', title: '填备注', tip: '应正常继续', action: 'fill', value: 'OK' },
          ]);
          await new Promise(resolve => setTimeout(resolve, 60));
        });
        expect(exec.getState().status, `${url} vs ${targetView}`).toBe('completed');
        expect(input.value, `${url} vs ${targetView}`).toBe('OK');
      }
    } finally {
      root.remove();
      window.history.replaceState(null, '', prevUrl);
    }
  });

  it('handles unsaved-changes guard dialogs smoothly: spotlights unsaved.discard on neutral nav, auto-clicks discard when user authorizes leaving, and blocks unauthorized discard clicks', async () => {
    const prevUrl = window.location.pathname + window.location.search;
    const root = document.createElement('div');
    document.body.append(root);
    window.history.replaceState(null, '', '/?view=products');

    let leftToDevelopment = false;
    const makeGuardDialog = () => {
      const dlg = document.createElement('div');
      dlg.setAttribute('role', 'dialog');
      dlg.setAttribute('aria-modal', 'true');
      const h2 = document.createElement('h2');
      h2.textContent = '离开此页面？';
      const stayBtn = document.createElement('button');
      stayBtn.type = 'button';
      stayBtn.dataset.aiGuide = 'unsaved.stay';
      stayBtn.textContent = '继续编辑';
      const discardBtn = document.createElement('button');
      discardBtn.type = 'button';
      discardBtn.dataset.aiGuide = 'unsaved.discard';
      discardBtn.textContent = '放弃更改离开';
      discardBtn.addEventListener('click', () => {
        leftToDevelopment = true;
        dlg.remove();
        window.history.replaceState(null, '', '/?view=development');
      });
      setBox(dlg, 360, 180, 100, 100);
      setBox(stayBtn, 100, 34, 120, 220);
      setBox(discardBtn, 120, 34, 240, 220);
      dlg.append(h2, stayBtn, discardBtn);
      return { dlg, stayBtn, discardBtn };
    };

    try {
      // 1) 中性切页（未授权放弃）-> 弹出未保存弹窗后高亮 unsaved.discard 并暂停 waiting_confirm，不擅自丢草稿
      let currentDlg = makeGuardDialog();
      const neutralExec = new UiAgentExecutor({
        stepDelayMs: 0,
        waitTimeoutMs: 120,
        getRoot: () => root,
        onNavigate: () => {
          document.body.append(currentDlg.dlg);
        },
      });
      await act(async () => {
        neutralExec.start([{ target: 'nav.development', title: '开发与寻样', tip: '切到开发与寻样', action: 'navigate', value: 'development' }]);
        await new Promise(resolve => setTimeout(resolve, 40));
      });
      expect(neutralExec.getState().status).toBe('waiting_confirm');
      expect(neutralExec.getState().currentStep?.target).toBe('unsaved.discard');
      expect(leftToDevelopment).toBe(false);
      neutralExec.stop();

      // 2) 未授权直接 click unsaved.discard -> 仍安全降级为 waiting_confirm，不擅自点
      const unauthClickExec = new UiAgentExecutor({ stepDelayMs: 0, waitTimeoutMs: 120, getRoot: () => root });
      await act(async () => {
        unauthClickExec.start([{ target: 'unsaved.discard', title: '放弃更改离开', tip: '离开', action: 'click', inModal: true }], { allowAutoDiscardUnsaved: false });
        await new Promise(resolve => setTimeout(resolve, 40));
      });
      expect(unauthClickExec.getState().status).toBe('waiting_confirm');
      expect(leftToDevelopment).toBe(false);
      unauthClickExec.stop();

      // 3) 用户明确说「放弃离开」-> 直接 click unsaved.discard，真实触发离开并切到开发与寻样
      const authClickExec = new UiAgentExecutor({ stepDelayMs: 0, waitTimeoutMs: 120, getRoot: () => root });
      await act(async () => {
        authClickExec.start([{ target: 'unsaved.discard', title: '放弃更改离开', tip: '离开', action: 'click', inModal: true }], { allowAutoDiscardUnsaved: true });
        await new Promise(resolve => setTimeout(resolve, 40));
      });
      expect(authClickExec.getState().status).toBe('completed');
      expect(leftToDevelopment).toBe(true);
      expect(window.location.search).toContain('view=development');
      currentDlg.dlg.remove();

      // 4) 一句话「不用保存了，直接去开发与寻样」（allowAutoDiscardUnsaved: true）-> 切页遇未保存弹窗自动点击放弃更改离开并抵达开发与寻样
      leftToDevelopment = false;
      window.history.replaceState(null, '', '/?view=products');
      currentDlg = makeGuardDialog();
      const oneShotExec = new UiAgentExecutor({
        stepDelayMs: 0,
        waitTimeoutMs: 120,
        getRoot: () => root,
        onNavigate: () => {
          document.body.append(currentDlg.dlg);
        },
      });
      await act(async () => {
        oneShotExec.start(
          [{ target: 'nav.development', title: '开发与寻样', tip: '前往开发与寻样', action: 'navigate', value: 'development' }],
          { allowAutoDiscardUnsaved: true },
        );
        await new Promise(resolve => setTimeout(resolve, 50));
      });
      expect(oneShotExec.getState().status).toBe('completed');
      expect(leftToDevelopment).toBe(true);
      expect(window.location.search).toContain('view=development');
      currentDlg.dlg.remove();

      // 5) 自定义开发案未保存弹窗「离开未保存的开发案？」/「放弃并返回」同样支持一句话自动离开，且非填表 confirm_gate 不误说「已填好」
      let leftDevToOrders = false;
      window.history.replaceState(null, '', '/?view=development/new');
      const devDlg = document.createElement('div');
      devDlg.setAttribute('role', 'dialog');
      devDlg.setAttribute('aria-modal', 'true');
      const devH2 = document.createElement('h2');
      devH2.textContent = '离开未保存的开发案？';
      const devDiscard = document.createElement('button');
      devDiscard.type = 'button';
      devDiscard.dataset.aiGuide = 'unsaved.discard';
      devDiscard.textContent = '放弃并返回';
      devDiscard.addEventListener('click', () => {
        leftDevToOrders = true;
        devDlg.remove();
        window.history.replaceState(null, '', '/?view=orders');
      });
      setBox(devDlg, 380, 180, 100, 100);
      setBox(devDiscard, 110, 34, 220, 220);
      devDlg.append(devH2, devDiscard);
      const devOneShotExec = new UiAgentExecutor({
        stepDelayMs: 0,
        waitTimeoutMs: 120,
        getRoot: () => root,
        onNavigate: () => {
          document.body.append(devDlg);
        },
      });
      await act(async () => {
        devOneShotExec.start(
          [{ target: 'nav.orders', title: '订单管理', tip: '切到订单管理', action: 'navigate', value: 'orders' }],
          { allowAutoDiscardUnsaved: true },
        );
        await new Promise(resolve => setTimeout(resolve, 50));
      });
      expect(devOneShotExec.getState().status).toBe('completed');
      expect(leftDevToOrders).toBe(true);
      expect(window.location.search).toContain('view=orders');
      devDlg.remove();
    } finally {
      root.remove();
      window.history.replaceState(null, '', prevUrl);
    }
  });

  it('Track B P0-2 & P2-1: drills down wrapper data-ai-guide clicks, allows benign import openers, protects modal/wizard footer primary write buttons, and surfaces real disabled reasons', async () => {
    const root = document.createElement('div');
    root.className = 'mist-root';
    document.body.append(root);
    try {
      // 1. Wrapper around benign import opener (invoices.import) delegates click to inner button
      let importClicked = 0;
      const importWrap = document.createElement('span');
      importWrap.dataset.aiGuide = 'invoices.import';
      importWrap.dataset.aiGuideLabel = '导入期初应收';
      const importBtn = document.createElement('button');
      importBtn.type = 'button';
      importBtn.textContent = '导入期初应收';
      importBtn.addEventListener('click', () => { importClicked += 1; });
      importWrap.append(importBtn);
      setBox(importWrap, 140, 36, 40, 60);
      setBox(importBtn, 140, 36, 40, 60);

      // 2. Wrapper around disabled StatCard button delegates disabled-check & surfaces real title/reason (P2-1)
      const disabledWrap = document.createElement('div');
      disabledWrap.dataset.aiGuide = 'dashboard.orders';
      const disabledBtn = document.createElement('button');
      disabledBtn.type = 'button';
      disabledBtn.disabled = true;
      disabledBtn.dataset.aiGuideDisabledReason = '需先配置公司抬头后方可操作';
      disabledBtn.textContent = '履行中订单';
      disabledWrap.append(disabledBtn);
      setBox(disabledWrap, 180, 72, 40, 120);
      setBox(disabledBtn, 180, 72, 40, 120);

      // 3. Modal footer primary write button without explicit sensitive keywords is protected; wizard footer "下一步" remains allowed
      const dlgFoot = document.createElement('div');
      dlgFoot.className = 'mist-dialog-foot';
      const createBtn = document.createElement('button');
      createBtn.type = 'button';
      createBtn.setAttribute('data-variant', 'primary');
      createBtn.textContent = '新建档案';
      const nextBtn = document.createElement('button');
      nextBtn.type = 'button';
      nextBtn.setAttribute('data-variant', 'primary');
      nextBtn.dataset.aiGuide = 'order-create.next';
      nextBtn.textContent = '下一步';
      dlgFoot.append(createBtn, nextBtn);

      // 4. All new benign import openers are recognized
      for (const openerKey of ['products.import', 'invoices.import', 'finance.payables.import-opening', 'data-center.import.customer']) {
        const b = document.createElement('button');
        b.type = 'button';
        b.dataset.aiGuide = openerKey;
        b.textContent = '导入';
        expect(isSensitiveElement(b), openerKey).toBe(false);
        expect(isSensitiveActionTarget({ target: openerKey, title: '导入', tip: '打开导入', action: 'click' }, b), openerKey).toBe(false);
      }
      expect(isSensitiveElement(createBtn)).toBe(true);
      expect(isSensitiveElement(nextBtn)).toBe(false);

      root.append(importWrap, disabledWrap, dlgFoot);
      expect(resolveClickableDescendant(importWrap)).toBe(importBtn);

      const exec1 = new UiAgentExecutor({ stepDelayMs: 0, waitTimeoutMs: 120, getRoot: () => root });
      await act(async () => {
        exec1.start([{ target: 'invoices.import', title: '导入期初应收', tip: '打开导入弹窗', action: 'click' }]);
        await new Promise(r => setTimeout(r, 30));
      });
      expect(exec1.getState().status).toBe('completed');
      expect(importClicked).toBe(1);
      exec1.stop();

      const exec2 = new UiAgentExecutor({ stepDelayMs: 0, waitTimeoutMs: 120, getRoot: () => root });
      await act(async () => {
        exec2.start([{ target: 'dashboard.orders', title: '履行中订单', tip: '打开列表', action: 'click' }]);
        await new Promise(r => setTimeout(r, 30));
      });
      expect(exec2.getState().status).toBe('waiting_confirm');
      expect(exec2.getState().statusText).toBe('需先配置公司抬头后方可操作');
      exec2.stop();
    } finally {
      root.remove();
    }
  });

  it('Track B P0-5 & P1-2: re-filters pre-filled AutocompleteInput, sanitizes number units/currency, normalizes short/relative dates, and fills OptionInput __custom__ inputs', async () => {
    // 1. P1-2 Number sanitization & invalid rejection
    expect(normalizeNumberInputValue('$1,250.50')).toBe('1250.50');
    expect(normalizeNumberInputValue('¥１，２００元')).toBe('1200');
    expect(normalizeNumberInputValue('300米')).toBe('300');
    expect(normalizeNumberInputValue('280g')).toBe('280');
    expect(normalizeNumberInputValue('15.5 kg')).toBe('15.5');
    expect(normalizeNumberInputValue('150cm')).toBe('150');
    expect(normalizeNumberInputValue('12%')).toBe('12');
    expect(normalizeNumberInputValue('200码')).toBe('200');
    expect(normalizeNumberInputValue('50件')).toBe('50');
    expect(normalizeNumberInputValue('待定数量')).toBeNull();

    const numInput = document.createElement('input');
    numInput.type = 'number';
    numInput.dataset.aiGuide = 'order.qty';
    setBox(numInput, 160, 36, 40, 60);
    document.body.append(numInput);
    expect(setReactControlValue(numInput, '￥1,500米')).toBe(true);
    expect(numInput.value).toBe('1500');
    expect(setReactControlValue(numInput, '待定')).toBe(false);
    expect(numInput.value).toBe('1500');
    numInput.remove();

    // 2. P1-2 Extended date formats (M月D日, M/D, N天后, 月底/本月底/下月底)
    const base = new Date(2026, 3, 10); // 2026-04-10
    expect(normalizeDateInputValue('5月20日', base)).toBe('2026-05-20');
    expect(normalizeDateInputValue('6/8', base)).toBe('2026-06-08');
    expect(normalizeDateInputValue('7天后', base)).toBe('2026-04-17');
    expect(normalizeDateInputValue('月底', base)).toBe('2026-04-30');
    expect(normalizeDateInputValue('本月底', base)).toBe('2026-04-30');
    expect(normalizeDateInputValue('下月底', base)).toBe('2026-05-31');
    expect(normalizeDateInputValue('2月30日', base)).toBeNull();

    // 3. P0-5 Pre-filled AutocompleteInput clears old filter to select another option, and restores on unmatched
    function PreFilledAndOptionForm() {
      const [customer, setCustomer] = React.useState('上海华纺');
      const [paymentTerm, setPaymentTerm] = React.useState('');
      const autoRef = React.useRef<HTMLInputElement>(null);
      React.useLayoutEffect(() => {
        if (autoRef.current) setBox(autoRef.current, 200, 36, 40, 60);
      }, []);
      return React.createElement(
        MistRoot,
        null,
        React.createElement(
          'div',
          { className: 'mist-canvas' },
          React.createElement(AutocompleteInput, {
            ref: autoRef,
            name: 'prefilledCustomer',
            'aria-label': '签约客户',
            list: 'trackb-prefilled-list',
            'data-ai-free-text': 'false',
            value: customer,
            onChange: (e: React.ChangeEvent<HTMLInputElement>) => setCustomer(e.target.value),
          }),
          React.createElement(
            'datalist',
            { id: 'trackb-prefilled-list' },
            React.createElement('option', { value: '上海华纺' }),
            React.createElement('option', { value: '杭州恒源纺织' }),
            React.createElement('option', { value: '宁波瑞丰' }),
          ),
          React.createElement(
            'label',
            { className: 'mist-field' },
            React.createElement('span', { className: 'mist-field-label' }, '付款条款'),
            React.createElement(OptionInput, {
              ariaLabel: '付款条款',
              value: paymentTerm,
              onChange: setPaymentTerm,
              options: [
                { value: 'T/T 30% 定金 + 70% 见提单', label: 'T/T 30% 定金 + 70% 见提单' },
                { value: 'L/C 即期', label: 'L/C 即期' },
              ],
            }),
          ),
          React.createElement('output', { 'data-testid': 'payment-out' }, paymentTerm),
        ),
      );
    }

    const host = render(React.createElement(PreFilledAndOptionForm));
    const mistRoot = host.querySelector<HTMLElement>('.mist-root')!;
    for (const el of Array.from(mistRoot.querySelectorAll<HTMLElement>('input, select, .mist-select-field'))) {
      setBox(el, 200, 36, 40, 60);
    }

    const executor = new UiAgentExecutor({ stepDelayMs: 0, waitTimeoutMs: 400, getRoot: () => mistRoot });
    // Pre-filled '上海华纺' -> select '杭州恒源纺织' succeeds!
    await act(async () => {
      executor.start([
        { target: 'field:prefilledCustomer', title: '切换客户', tip: '选择新客户', action: 'select', value: '杭州恒源纺织' },
      ]);
      await new Promise(r => setTimeout(r, 80));
    });
    expect(executor.getState().status).toBe('completed');
    expect(host.querySelector<HTMLInputElement>('input[name="prefilledCustomer"]')?.value).toBe('杭州恒源纺织');

    // Truly unmatched value restores '杭州恒源纺织' instead of corrupting field
    await act(async () => {
      executor.start([
        { target: 'field:prefilledCustomer', title: '选不存在客户', tip: '应恢复原值', action: 'select', value: '火星纺织厂' },
      ]);
      await new Promise(r => setTimeout(r, 80));
    });
    expect(executor.getState().status).toBe('waiting_confirm');
    expect(host.querySelector<HTMLInputElement>('input[name="prefilledCustomer"]')?.value).toBe('杭州恒源纺织');

    // 4. P1-2 OptionInput __custom__: selects __custom__ and fills newly mounted custom input
    await act(async () => {
      executor.start([
        { target: 'field:付款条款', title: '填写自定义付款条款', tip: '切入自定义输入', action: 'select', value: '月结45天含税电汇' },
      ]);
      await new Promise(r => setTimeout(r, 80));
    });
    expect(executor.getState().status).toBe('completed');
    expect(host.querySelector('[data-testid="payment-out"]')?.textContent).toBe('月结45天含税电汇');
    executor.stop();
  });

  it('Track B P1-4 & P2-4: falls back to computeFieldGuideKey on untagged unsaved modal discard button, and uses auto scroll for far elements vs smooth for near', async () => {
    const root = document.createElement('div');
    root.className = 'mist-root';
    document.body.append(root);
    try {
      // 1. P1-4: custom unsaved dialog without data-ai-guide still spotlights field:放弃更改离开
      const customDlg = document.createElement('div');
      customDlg.setAttribute('role', 'dialog');
      customDlg.setAttribute('aria-modal', 'true');
      const h2 = document.createElement('h2');
      h2.textContent = '离开此页面？';
      const discardBtn = document.createElement('button');
      discardBtn.type = 'button';
      discardBtn.textContent = '放弃更改离开';
      setBox(customDlg, 320, 160, 100, 100);
      setBox(discardBtn, 120, 34, 200, 200);
      customDlg.append(h2, discardBtn);

      const navExec = new UiAgentExecutor({
        stepDelayMs: 0,
        waitTimeoutMs: 120,
        getRoot: () => root,
        onNavigate: () => { document.body.append(customDlg); },
      });
      await act(async () => {
        navExec.start([{ target: 'nav.crm', title: '客户管理', tip: '跳转', action: 'navigate', value: 'crm' }]);
        await new Promise(r => setTimeout(r, 40));
      });
      expect(navExec.getState().status).toBe('waiting_confirm');
      expect(navExec.getState().currentStep?.target).toBe('field:放弃更改离开');
      navExec.stop();
      customDlg.remove();

      // 2. P2-4: far element (> 0.8 * vh) scrolls with behavior='auto', near element scrolls with 'smooth'
      const farInput = document.createElement('input');
      farInput.name = 'farField';
      setBox(farInput, 160, 34, 40, 2200);
      const farScrollSpy = vi.fn();
      farInput.scrollIntoView = farScrollSpy;

      const nearInput = document.createElement('input');
      nearInput.name = 'nearField';
      setBox(nearInput, 160, 34, 40, 900);
      const nearScrollSpy = vi.fn();
      nearInput.scrollIntoView = nearScrollSpy;

      root.append(farInput, nearInput);
      const scrollExec = new UiAgentExecutor({ stepDelayMs: 0, waitTimeoutMs: 120, getRoot: () => root });
      await act(async () => {
        scrollExec.start([
          { target: 'field:farField', title: '远端字段', tip: '填写', action: 'fill', value: 'A' },
          { target: 'field:nearField', title: '近端字段', tip: '填写', action: 'fill', value: 'B' },
        ]);
        await new Promise(r => setTimeout(r, 50));
      });
      expect(farScrollSpy).toHaveBeenCalledWith(expect.objectContaining({ behavior: 'auto' }));
      expect(nearScrollSpy).toHaveBeenCalledWith(expect.objectContaining({ behavior: 'smooth' }));
      scrollExec.stop();
    } finally {
      root.remove();
    }
  });

  it('W2-B LIVE-1 & P1-1 & P0-2: exempts benign openers, data-ai-sensitive="false", wizard step buttons and form checkboxes while enforcing expanded direct-write sensitivity', async () => {
    const root = document.createElement('div');
    root.className = 'mist-root';
    document.body.append(root);
    try {
      // 1. LIVE-1: benign form openers & opener texts are NOT sensitive
      for (const [guide, label] of [
        ['cockpit.new-dev', '+ 新建开发案'],
        ['cockpit.new-task', '新建待办'],
        ['order-source.manual', '手工新建订单'],
        ['orders.create', '新建订单'],
        ['development.create', '新建开发案'],
        ['quotations.create', '新建报价单'],
        ['products.create', '新建产品档案'],
        ['custom.opener', '从报价单新建'],
        ['custom.tpl', '下载导入模板'],
      ] as const) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.dataset.aiGuide = guide;
        btn.textContent = label;
        root.append(btn);
        expect(isSensitiveElement(btn)).toBe(false);
        expect(isSensitiveActionTarget({ target: guide, title: label, tip: '', action: 'click' }, btn)).toBe(false);
      }

      // 2. LIVE-1: misclassified confirm_gate on cockpit.new-dev & order-source.manual is rescued & preserves shouldContinueAfterMount
      let manualClicked = false;
      const manualBtn = root.querySelector<HTMLButtonElement>('[data-ai-guide="order-source.manual"]')!;
      setBox(manualBtn, 160, 36);
      manualBtn.addEventListener('click', () => { manualClicked = true; });
      const openerExec = new UiAgentExecutor({ stepDelayMs: 0, waitTimeoutMs: 120, getRoot: () => root });
      await act(async () => {
        openerExec.start([
          { target: 'order-source.manual', title: '手工新建订单', tip: '打开空白建单页', action: 'confirm_gate', requiresConfirm: true, continueAfterMount: true },
        ]);
        await new Promise(r => setTimeout(r, 40));
      });
      expect(manualClicked).toBe(true);
      expect(openerExec.getState().status).toBe('completed');
      expect(openerExec.getState().shouldContinueAfterMount).toBe(true);
      openerExec.stop();

      // 3. P1-1: explicit data-ai-sensitive="false" wins FIRST (even with sensitive text like 解析并导入)
      const parseBtn = document.createElement('button');
      parseBtn.type = 'button';
      parseBtn.dataset.aiSensitive = 'false';
      parseBtn.textContent = '解析并导入';
      root.append(parseBtn);
      expect(isSensitiveElement(parseBtn)).toBe(false);
      expect(isSensitiveActionTarget({ target: 'field:解析并导入', title: '解析并导入', tip: '', action: 'click' }, parseBtn)).toBe(false);

      // 4. P1-1: wizard step buttons (.mist-vsteps > button, button.mist-step) named "确认提交" are exempt unless data-ai-sensitive="true"
      const vsteps = document.createElement('div');
      vsteps.className = 'mist-vsteps';
      const stepBtn = document.createElement('button');
      stepBtn.type = 'button';
      stepBtn.textContent = '确认提交';
      vsteps.append(stepBtn);
      const mistStepBtn = document.createElement('button');
      mistStepBtn.type = 'button';
      mistStepBtn.className = 'mist-step';
      mistStepBtn.textContent = '确认提交';
      const lockedStepBtn = document.createElement('button');
      lockedStepBtn.type = 'button';
      lockedStepBtn.className = 'mist-step';
      lockedStepBtn.dataset.aiSensitive = 'true';
      lockedStepBtn.textContent = '确认提交';
      root.append(vsteps, mistStepBtn, lockedStepBtn);
      expect(isSensitiveElement(stepBtn)).toBe(false);
      expect(isSensitiveElement(mistStepBtn)).toBe(false);
      expect(isSensitiveElement(lockedStepBtn)).toBe(true);

      // 5. P1-1: form-local checkbox/radio with "确认" label (e.g. 拟发范围确认) is exempt; switch & explicit data-ai-sensitive="true" stay sensitive
      const form = document.createElement('form');
      form.className = 'mist-form';
      const chkLabel = document.createElement('label');
      chkLabel.className = 'mist-check';
      const chk = document.createElement('input');
      chk.type = 'checkbox';
      chk.setAttribute('aria-label', '拟发范围确认');
      chkLabel.append(chk, document.createTextNode('拟发范围确认'));
      const lockedChk = document.createElement('input');
      lockedChk.type = 'checkbox';
      lockedChk.dataset.aiSensitive = 'true';
      lockedChk.setAttribute('aria-label', '确认直接放行');
      const sw = document.createElement('button');
      sw.type = 'button';
      sw.setAttribute('role', 'switch');
      sw.setAttribute('aria-label', '确认自动发送');
      form.append(chkLabel, lockedChk, sw);
      root.append(form);
      expect(isSensitiveElement(chk)).toBe(false);
      expect(isSensitiveElement(chkLabel)).toBe(false);
      expect(isSensitiveElement(lockedChk)).toBe(true);
      expect(isSensitiveElement(sw)).toBe(true);

      // 6. P0-2: expanded direct-write Chinese verbs MUST be caught by SENSITIVE_ZH_RE
      for (const writeText of [
        '移除',
        '写入报价',
        '认领任务',
        '接手本票',
        '发起超量出运申请',
        '完成单证准备',
        '完成发货准备',
        '一键建报关草稿',
        '生成正式报价单',
        '生成草稿水印版',
        '生成采购单',
        '生成加工合同',
        '生成 CI',
        '生成 PL',
      ]) {
        const b = document.createElement('button');
        b.type = 'button';
        b.textContent = writeText;
        root.append(b);
        expect(isSensitiveElement(b), `expected sensitive: ${writeText}`).toBe(true);
      }
    } finally {
      root.remove();
    }
  });

  it('W2-B LIVE-2: pauses immediately with validationErrors when clicking Next does not advance wizard, and selects ChoiceCards [role="radiogroup"] options cleanly', async () => {
    function DevWizardHarness() {
      const [step, setStep] = React.useState(0);
      const [reqType, setReqType] = React.useState('');
      const [err, setErr] = React.useState('');

      return React.createElement(
        MistRoot,
        null,
        React.createElement(
          'div',
          { className: 'mist-canvas' },
          React.createElement(
            'div',
            { className: 'mist-wizard' },
            React.createElement(
              'div',
              { className: 'mist-vsteps' },
              React.createElement('button', { type: 'button', 'aria-current': step === 0 ? 'step' : undefined }, '基本信息'),
              React.createElement('button', { type: 'button', 'aria-current': step === 1 ? 'step' : undefined }, '规格参数'),
            ),
            err ? React.createElement('div', { role: 'alert', className: 'mist-banner', 'data-tone': 'bad' }, err) : null,
            step === 0
              ? React.createElement(
                  'div',
                  { role: 'radiogroup', 'data-ai-guide': 'dev-create.request-type', 'aria-label': '客户要求类型' },
                  React.createElement(
                    'button',
                    {
                      type: 'button',
                      role: 'radio',
                      'aria-checked': reqType === 'MATCH_SAMPLE' ? 'true' : 'false',
                      onClick: () => { setReqType('MATCH_SAMPLE'); setErr(''); },
                    },
                    '来样仿制',
                  ),
                  React.createElement(
                    'button',
                    {
                      type: 'button',
                      role: 'radio',
                      'aria-checked': reqType === 'CUSTOM_SPEC' ? 'true' : 'false',
                      onClick: () => { setReqType('CUSTOM_SPEC'); setErr(''); },
                    },
                    '按规格开发',
                  ),
                )
              : React.createElement('div', { 'data-testid': 'step-2-ready' }, '已进入第2步'),
            React.createElement(
              'div',
              { className: 'mist-form-footer' },
              React.createElement(
                'button',
                {
                  type: 'button',
                  'data-ai-guide': 'dev-create.next',
                  onClick: () => {
                    if (!reqType) {
                      setErr('请选择客户要求类型');
                      return;
                    }
                    setErr('');
                    setStep(1);
                  },
                },
                '下一步',
              ),
            ),
          ),
        ),
      );
    }

    const host = render(React.createElement(DevWizardHarness));
    const mistRoot = host.querySelector<HTMLElement>('.mist-root')!;
    for (const el of Array.from(mistRoot.querySelectorAll<HTMLElement>('div, button'))) {
      setBox(el, 160, 36);
    }

    const executor = new UiAgentExecutor({ stepDelayMs: 0, waitTimeoutMs: 200, getRoot: () => mistRoot });

    // 1. Clicking Next before selecting required radiogroup triggers validation alert & does not advance -> pauses cleanly with validationErrors & no continuation
    await act(async () => {
      executor.start([
        { target: 'dev-create.next', title: '下一步', tip: '进入规格参数', action: 'click', continueAfterMount: true },
      ]);
      await new Promise(r => setTimeout(r, 80));
    });
    expect(executor.getState().status).toBe('waiting_confirm');
    expect(executor.getState().validationErrors).toEqual(['请选择客户要求类型']);
    expect(executor.getState().statusText).toContain('请选择客户要求类型');
    expect(executor.getState().shouldContinueAfterMount).toBeFalsy();

    // 2. Selecting ChoiceCards radiogroup option then clicking Next advances cleanly to step 2
    await act(async () => {
      executor.start([
        { target: 'dev-create.request-type', title: '选择客户要求类型', tip: '选择来样仿制', action: 'select', value: '来样仿制' },
        { target: 'dev-create.next', title: '下一步', tip: '进入规格参数', action: 'click', continueAfterMount: true },
      ]);
      await new Promise(r => setTimeout(r, 120));
    });
    expect(executor.getState().status).toBe('completed');
    expect(executor.getState().shouldContinueAfterMount).toBe(true);
    expect(host.querySelector('[data-testid="step-2-ready"]')?.textContent).toBe('已进入第2步');
    executor.stop();
  });

  it('W2-B P0-5 & P1-3 & P1-4: OptionInput __custom__ uses strict preset matching without substring hijack, default AutocompleteInput preserves free text on fill/select, and inputMode=decimal/numeric normalizes numbers', async () => {
    function ComplexWidgetHarness() {
      const [port, setPort] = React.useState('');
      const [fabric, setFabric] = React.useState('');
      const [spec, setSpec] = React.useState('');
      const [price, setPrice] = React.useState('');
      const [qty, setQty] = React.useState('');

      return React.createElement(
        MistRoot,
        null,
        React.createElement(
          'div',
          { className: 'mist-canvas' },
          // P0-5: OptionInput with overlapping presets ("上海港" vs "上海港外高桥")
          React.createElement(
            'label',
            { className: 'mist-field' },
            React.createElement('span', { className: 'mist-field-label' }, '装运港'),
            React.createElement(OptionInput, {
              ariaLabel: '装运港',
              value: port,
              onChange: setPort,
              options: [
                { value: '上海港', label: '上海港' },
                { value: '宁波港', label: '宁波港' },
              ],
            }),
          ),
          // P0-5: OptionInput with ambiguous presets ("全棉 200g" / "全棉 260g")
          React.createElement(
            'label',
            { className: 'mist-field' },
            React.createElement('span', { className: 'mist-field-label' }, '面料档位'),
            React.createElement(OptionInput, {
              ariaLabel: '面料档位',
              value: fabric,
              onChange: setFabric,
              options: [
                { value: '全棉 200g', label: '全棉 200g' },
                { value: '全棉 260g', label: '全棉 260g' },
              ],
            }),
          ),
          // P1-3: Default free-text AutocompleteInput (auto data-ai-free-text="true")
          React.createElement(AutocompleteInput, {
            name: 'freeSpec',
            'aria-label': '面料品名',
            list: 'w2b-free-spec-list',
            value: spec,
            onChange: e => setSpec(e.target.value),
          }),
          React.createElement(
            'datalist',
            { id: 'w2b-free-spec-list' },
            React.createElement('option', { value: '21S 全棉斜纹' }),
            React.createElement('option', { value: '32S 人棉平纹' }),
          ),
          // P1-4: text inputs with inputMode="decimal" / "numeric" (like OrderNumberInput / QcWorkbenchPage)
          React.createElement('input', {
            type: 'text',
            inputMode: 'decimal',
            name: 'orderPrice',
            'aria-label': '单价',
            value: price,
            onChange: e => setPrice(e.target.value),
          }),
          React.createElement('input', {
            type: 'text',
            inputMode: 'numeric',
            name: 'rollQty',
            'aria-label': '卷数',
            value: qty,
            onChange: e => setQty(e.target.value),
          }),
          React.createElement('output', { 'data-testid': 'port-out' }, port),
          React.createElement('output', { 'data-testid': 'fabric-out' }, fabric),
          React.createElement('output', { 'data-testid': 'spec-out' }, spec),
          React.createElement('output', { 'data-testid': 'price-out' }, price),
          React.createElement('output', { 'data-testid': 'qty-out' }, qty),
        ),
      );
    }

    const host = render(React.createElement(ComplexWidgetHarness));
    const mistRoot = host.querySelector<HTMLElement>('.mist-root')!;
    for (const el of Array.from(mistRoot.querySelectorAll<HTMLElement>('input, select, .mist-select-field'))) {
      setBox(el, 200, 36);
    }

    const executor = new UiAgentExecutor({ stepDelayMs: 0, waitTimeoutMs: 300, getRoot: () => mistRoot });

    // 1. P0-5: "上海港洋山" must NOT be reverse-substring hijacked into preset "上海港" -> auto-switches to __custom__ and fills custom input!
    // And ambiguous "全棉" (matches both 全棉 200g and 全棉 260g) also auto-switches to __custom__ and fills "全棉"!
    await act(async () => {
      executor.start([
        { target: 'field:装运港', title: '填写装运港', tip: '自定义港口', action: 'select', value: '上海港洋山' },
        { target: 'field:面料档位', title: '填写面料档位', tip: '自定义面料', action: 'select', value: '全棉' },
      ]);
      await new Promise(r => setTimeout(r, 120));
    });
    expect(executor.getState().status).toBe('completed');
    expect(host.querySelector('[data-testid="port-out"]')?.textContent).toBe('上海港洋山');
    expect(host.querySelector('[data-testid="fabric-out"]')?.textContent).toBe('全棉');

    // Exact preset match still selects preset cleanly
    await act(async () => {
      executor.start([
        { target: 'field:装运港', title: '选择宁波港', tip: '精确命中预设', action: 'select', value: '宁波港' },
      ]);
      await new Promise(r => setTimeout(r, 80));
    });
    expect(executor.getState().status).toBe('completed');
    expect(host.querySelector('[data-testid="port-out"]')?.textContent).toBe('宁波港');

    // 2. P1-3: Default AutocompleteInput with data-ai-free-text="true"
    // 2a. fill partial substring "全棉斜纹" must NOT be overwritten to "21S 全棉斜纹"
    await act(async () => {
      executor.start([
        { target: 'field:freeSpec', title: '填写面料品名', tip: '保留用户输入', action: 'fill', value: '全棉斜纹' },
      ]);
      await new Promise(r => setTimeout(r, 80));
    });
    expect(executor.getState().status).toBe('completed');
    expect(host.querySelector('[data-testid="spec-out"]')?.textContent).toBe('全棉斜纹');

    // 2b. action="select" with non-datalist free text falls back to free-text fill without stalling!
    await act(async () => {
      executor.start([
        { target: 'field:freeSpec', title: '填写新品面料', tip: '自由输入回退', action: 'select', value: '40S 桑蚕丝双绉' },
      ]);
      await new Promise(r => setTimeout(r, 80));
    });
    expect(executor.getState().status).toBe('completed');
    expect(host.querySelector('[data-testid="spec-out"]')?.textContent).toBe('40S 桑蚕丝双绉');

    // 2c. Exact match still selects and closes listbox cleanly
    await act(async () => {
      executor.start([
        { target: 'field:freeSpec', title: '精确选择面料', tip: '精确点选', action: 'select', value: '32S 人棉平纹' },
      ]);
      await new Promise(r => setTimeout(r, 80));
    });
    expect(executor.getState().status).toBe('completed');
    expect(host.querySelector('[data-testid="spec-out"]')?.textContent).toBe('32S 人棉平纹');
    expect(document.querySelector('[role="listbox"]')).toBeNull();

    // 3. P1-4: inputMode="decimal" & "numeric" sanitize currency/units and reject invalid numeric text
    await act(async () => {
      executor.start([
        { target: 'field:orderPrice', title: '填写单价', tip: '清洗币种与逗号', action: 'fill', value: 'US$1,250.50 元' },
        { target: 'field:rollQty', title: '填写卷数', tip: '清洗单位', action: 'fill', value: '200 卷' },
      ]);
      await new Promise(r => setTimeout(r, 100));
    });
    expect(executor.getState().status).toBe('completed');
    expect(host.querySelector('[data-testid="price-out"]')?.textContent).toBe('1250.50');
    expect(host.querySelector('[data-testid="qty-out"]')?.textContent).toBe('200');

    // Invalid numeric string on inputMode="decimal" stops with error status instead of corrupting field
    await act(async () => {
      executor.start([
        { target: 'field:orderPrice', title: '填写非法单价', tip: '应报错提示', action: 'fill', value: '待定价格' },
      ]);
      await new Promise(r => setTimeout(r, 80));
    });
    expect(executor.getState().status).toBe('error');
    expect(executor.getState().statusText).toContain('数字格式无效');
    expect(host.querySelector('[data-testid="price-out"]')?.textContent).toBe('1250.50');
    executor.stop();
  });

  it('Red Team W2-Frontend: blocks resend/regenerate/bind/sensitive-checkbox mutations and preserves HH:mm data-time-entry inputs', async () => {
    const host = document.createElement('div');
    host.className = 'mist-root';
    document.body.append(host);

    const resendBtn = document.createElement('button');
    resendBtn.textContent = '重发';
    const regenBtn = document.createElement('button');
    regenBtn.textContent = '重新生成';
    const authBtn = document.createElement('button');
    authBtn.textContent = '授权进入';
    const bindBtn = document.createElement('button');
    bindBtn.textContent = '验证并绑定';
    const sensitiveGroup = document.createElement('div');
    sensitiveGroup.className = 'mist-wizard';
    const sensitiveSpan = document.createElement('span');
    sensitiveSpan.setAttribute('data-ai-sensitive', 'true');
    const permCheckbox = document.createElement('input');
    permCheckbox.type = 'checkbox';
    sensitiveSpan.append(permCheckbox);
    sensitiveGroup.append(sensitiveSpan);

    const timeInput = document.createElement('input');
    timeInput.type = 'text';
    timeInput.setAttribute('data-time-entry', '');
    timeInput.setAttribute('inputmode', 'numeric');
    timeInput.setAttribute('aria-label', '时间');
    timeInput.dataset.aiGuide = 'rt.time';
    setBox(timeInput);

    host.append(resendBtn, regenBtn, authBtn, bindBtn, sensitiveGroup, timeInput);

    expect(isSensitiveElement(resendBtn)).toBe(true);
    expect(isSensitiveElement(regenBtn)).toBe(true);
    expect(isSensitiveElement(authBtn)).toBe(true);
    expect(isSensitiveElement(bindBtn)).toBe(true);
    expect(isSensitiveElement(permCheckbox)).toBe(true);

    const executor = new UiAgentExecutor({
      onStateChange: () => {},
      stepDelayMs: 0,
      waitTimeoutMs: 80,
    });
    await act(async () => {
      executor.start([{ target: 'rt.time', title: '填写时间', tip: '保留冒号', action: 'fill', value: '14:30' }]);
      await new Promise(r => setTimeout(r, 80));
    });
    expect(executor.getState().status).toBe('completed');
    expect(timeInput.value).toBe('14:30');
    executor.stop();
    host.remove();
  });

  it('W3-B P0-ENG-1/2/3/4: gates sensitive select/combobox/fill, variant="ai" & .mist-form-foot footers, Switch/Checkbox forwarding, and aligned ZH/opener lists', async () => {
    // 1) Newly added SENSITIVE_ZH_RE verbs are blocked while benign openers are allowed
    const newlyBlockedZh: Array<[string, string]> = [
      ['finance.offset', '冲抵发票'],
      ['handover.all', '整体交接'],
      ['approval.escalate', '提级上报'],
      ['account.logout', '退出登录'],
      ['notifications.read-all', '全部标为已读'],
      ['ai.disconnect', '断开连接'],
      ['team.archive', '生成并存档'],
      ['dev.save-draft', '存为草稿'],
      ['dev.cancel-sourcing', '取消寻样'],
      ['market.main-image', '设为主图'],
      ['samples.sync', '同步已返样版本'],
      ['customs.gen-draft', '生成报关单草稿'],
      ['marketing.pdf', '生成画册 PDF'],
      ['statements.gen', '生成对账单'],
      ['dev.gen-notice', '生成通知单'],
      ['trim.gen-notice', '生成辅料通知单'],
    ];
    for (const [target, title] of newlyBlockedZh) {
      expect(isSensitiveActionTarget({ target, title, tip: title, action: 'click' }), `${target}:${title}`).toBe(true);
    }

    const newlyAllowedOpeners: Array<[string, string]> = [
      ['production.release', '放行开产'],
      ['invoices.confirm', '确认开票'],
      ['finance.register-receipt', '登记收款'],
      ['finance.register-payment', '登记付款'],
      ['marketing.create', '创建活动'],
      ['bom.create', '新建参考成本表'],
      ['hr.create-team', '新建小组'],
      ['customs.rebate-file', '登记退税申报'],
      ['risks.ack', '接手'],
      ['documents.generate', '生成单据'],
      ['admin.seals-register', '登记印章'],
    ];
    for (const [target, title] of newlyAllowedOpeners) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.textContent = title;
      expect(isSensitiveActionTarget({ target, title, tip: '打开弹窗', action: 'click' }, btn), target).toBe(false);
    }

    // 2) P0-ENG-3: variant="ai" inside .mist-dialog-foot and primary inside .mist-form-foot are protected
    const dialogFoot = document.createElement('div');
    dialogFoot.className = 'mist-dialog-foot';
    const aiCommitBtn = document.createElement('button');
    aiCommitBtn.type = 'button';
    aiCommitBtn.dataset.variant = 'ai';
    aiCommitBtn.textContent = '开始整理';
    dialogFoot.append(aiCommitBtn);

    const formFoot = document.createElement('div');
    formFoot.className = 'mist-form-foot';
    const formPrimaryBtn = document.createElement('button');
    formPrimaryBtn.type = 'button';
    formPrimaryBtn.dataset.variant = 'primary';
    formPrimaryBtn.textContent = '继续处理';
    formFoot.append(formPrimaryBtn);

    const safeFormFootBtn = document.createElement('button');
    safeFormFootBtn.type = 'button';
    safeFormFootBtn.dataset.variant = 'primary';
    safeFormFootBtn.dataset.aiSensitive = 'false';
    safeFormFootBtn.textContent = '新建小组';
    formFoot.append(safeFormFootBtn);

    document.body.append(dialogFoot, formFoot);
    expect(isSensitiveElement(aiCommitBtn)).toBe(true);
    expect(isSensitiveElement(formPrimaryBtn)).toBe(true);
    expect(isSensitiveElement(safeFormFootBtn)).toBe(false);
    dialogFoot.remove();
    formFoot.remove();

    // 3) P0-ENG-1/2/4: runtime execution blocks sensitive Select, TextInput, combobox, Switch, and Checkbox without side effects
    let selectWrites = 0;
    let textBlurWrites = 0;
    let comboChanges = 0;
    let switchWrites = 0;
    let checkWrites = 0;

    function SensitiveSettingsHarness() {
      const [currency, setCurrency] = React.useState('USD');
      const [payMethod, setPayMethod] = React.useState('TT');
      const [displayName, setDisplayName] = React.useState('Mock Co');
      const [comboVal, setComboVal] = React.useState('USD');
      const [notifyOn, setNotifyOn] = React.useState(false);
      const [consent, setConsent] = React.useState(false);
      return React.createElement(
        MistRoot,
        null,
        React.createElement(
          'select',
          {
            'data-ai-guide': 'settings.currency',
            'data-ai-sensitive': 'true',
            value: currency,
            onChange: (e: React.ChangeEvent<HTMLSelectElement>) => {
              selectWrites++;
              setCurrency(e.target.value);
            },
          },
          React.createElement('option', { value: 'USD' }, 'USD'),
          React.createElement('option', { value: 'EUR' }, 'EUR'),
        ),
        React.createElement(
          'select',
          {
            'data-ai-guide': 'order.payMethod',
            'aria-label': '付款方式',
            value: payMethod,
            onChange: (e: React.ChangeEvent<HTMLSelectElement>) => setPayMethod(e.target.value),
          },
          React.createElement('option', { value: 'TT' }, 'T/T 电汇'),
          React.createElement('option', { value: 'LC' }, 'L/C 信用证'),
        ),
        React.createElement('input', {
          type: 'text',
          'data-ai-guide': 'settings.companyName',
          'data-ai-sensitive': 'true',
          value: displayName,
          onChange: (e: React.ChangeEvent<HTMLInputElement>) => setDisplayName(e.target.value),
          onBlur: () => { textBlurWrites++; },
        }),
        React.createElement('input', {
          type: 'text',
          role: 'combobox',
          'data-ai-guide': 'settings.combo',
          'data-ai-sensitive': 'true',
          value: comboVal,
          onChange: (e: React.ChangeEvent<HTMLInputElement>) => {
            comboChanges++;
            setComboVal(e.target.value);
          },
        }),
        React.createElement(Switch, {
          ariaLabel: '自动通知',
          'data-ai-sensitive': 'true',
          checked: notifyOn,
          onChange: (v: boolean) => {
            switchWrites++;
            setNotifyOn(v);
          },
        }),
        React.createElement(Checkbox, {
          label: '确认送出 AI 审阅',
          'data-ai-sensitive': 'true',
          checked: consent,
          onChange: (v: boolean) => {
            checkWrites++;
            setConsent(v);
          },
        }),
      );
    }

    const container = render(React.createElement(SensitiveSettingsHarness));
    const sensitiveSelect = container.querySelector<HTMLSelectElement>('[data-ai-guide="settings.currency"]')!;
    const normalSelect = container.querySelector<HTMLSelectElement>('[data-ai-guide="order.payMethod"]')!;
    const sensitiveText = container.querySelector<HTMLInputElement>('[data-ai-guide="settings.companyName"]')!;
    const sensitiveCombo = container.querySelector<HTMLInputElement>('[data-ai-guide="settings.combo"]')!;
    const switchInput = container.querySelector<HTMLInputElement>('.mist-switch input[type="checkbox"]')!;
    const checkInput = container.querySelector<HTMLInputElement>('.mist-check input[type="checkbox"]')!;
    switchInput.dataset.aiGuide = 'settings.notify';
    checkInput.dataset.aiGuide = 'advisor.consent';
    for (const el of [sensitiveSelect, normalSelect, sensitiveText, sensitiveCombo, switchInput, checkInput, switchInput.closest('label')!, checkInput.closest('label')!]) {
      setBox(el as HTMLElement, 140, 32, 20, 20);
    }

    // P0-ENG-4: Switch and Checkbox forward data-ai-sensitive to internal <input>
    expect(switchInput.getAttribute('data-ai-sensitive')).toBe('true');
    expect(checkInput.getAttribute('data-ai-sensitive')).toBe('true');

    const executor = new UiAgentExecutor({ stepDelayMs: 0, waitTimeoutMs: 120, getRoot: () => container });

    // P0-ENG-1: sensitive Select is downgraded to waiting_confirm without changing value
    await act(async () => {
      executor.start([{ target: 'settings.currency', title: '修改默认币种', tip: '切 EUR', action: 'select', value: 'EUR' }]);
      await flushMicrotasks(12);
    });
    expect(executor.getState().status).toBe('waiting_confirm');
    expect(executor.getState().safetyDowngraded).toBe(true);
    expect(selectWrites).toBe(0);
    expect(sensitiveSelect.value).toBe('USD');

    // Non-sensitive plain Select ("付款方式") still works normally without false-positive blocking
    await act(async () => {
      executor.start([{ target: 'order.payMethod', title: '选择付款方式', tip: '选择信用证', action: 'select', value: 'LC' }]);
      await flushMicrotasks(12);
    });
    expect(executor.getState().status).toBe('completed');
    expect(normalSelect.value).toBe('LC');

    // P0-ENG-2: sensitive TextInput fill is downgraded without mutating or blurring
    await act(async () => {
      executor.start([{ target: 'settings.companyName', title: '改公司显示名称', tip: '自动保存', action: 'fill', value: 'Hacked Co' }]);
      await flushMicrotasks(12);
    });
    expect(executor.getState().status).toBe('waiting_confirm');
    expect(textBlurWrites).toBe(0);
    expect(sensitiveText.value).toBe('Mock Co');

    // P0-ENG-2: sensitive combobox is downgraded without mutating
    await act(async () => {
      executor.start([{ target: 'settings.combo', title: '切换币种组合框', tip: '自动保存', action: 'select', value: 'EUR' }]);
      await flushMicrotasks(12);
    });
    expect(executor.getState().status).toBe('waiting_confirm');
    expect(comboChanges).toBe(0);
    expect(sensitiveCombo.value).toBe('USD');

    // P0-ENG-4: sensitive Switch & Checkbox are downgraded without toggling
    await act(async () => {
      executor.start([{ target: 'settings.notify', title: '开启自动通知', tip: '自动保存', action: 'select', value: '开启' }]);
      await flushMicrotasks(12);
    });
    expect(executor.getState().status).toBe('waiting_confirm');
    expect(switchWrites).toBe(0);

    await act(async () => {
      executor.start([{ target: 'advisor.consent', title: '勾选审阅同意', tip: '勾选同意', action: 'fill', value: 'true' }]);
      await flushMicrotasks(12);
    });
    expect(executor.getState().status).toBe('waiting_confirm');
    expect(checkWrites).toBe(0);

    // Red Team W3-B P1-1/P1-2/P1-3: wrapped <Select>, filter <Dropdown>, <ChoiceCards>, and nav.approvals are NOT falsely blocked
    const activeRoot = document.querySelector('.mist-root') ?? document.body;
    const extraHost = document.createElement('div');
    const wrappedSpan = document.createElement('span');
    wrappedSpan.dataset.aiGuide = 'reports.filter-currency';
    const wrappedSel = document.createElement('select');
    wrappedSel.innerHTML = '<option value="USD">结算美元</option><option value="CNY">结算人民币</option>';
    wrappedSpan.append(wrappedSel);
    setBox(wrappedSpan);
    setBox(wrappedSel);

    const navApprovals = document.createElement('button');
    navApprovals.dataset.aiGuide = 'nav.approvals';
    navApprovals.dataset.aiGuideLabel = '审批与放行';
    navApprovals.textContent = '审批与放行';
    setBox(navApprovals);
    let navApprovalsClicked = 0;
    navApprovals.addEventListener('click', () => { navApprovalsClicked += 1; });

    const radioGroup = document.createElement('div');
    radioGroup.setAttribute('role', 'radiogroup');
    radioGroup.setAttribute('aria-label', '选择待核销发票');
    radioGroup.dataset.aiGuide = 'finance.pick-inv';
    const radioOpt = document.createElement('button');
    radioOpt.setAttribute('role', 'radio');
    radioOpt.setAttribute('aria-checked', 'false');
    radioOpt.textContent = 'INV-001 核销发票';
    let radioPicked = false;
    radioOpt.addEventListener('click', () => { radioPicked = true; radioOpt.setAttribute('aria-checked', 'true'); });
    radioGroup.append(radioOpt);
    setBox(radioGroup);
    setBox(radioOpt);

    extraHost.append(wrappedSpan, navApprovals, radioGroup);
    activeRoot.append(extraHost);

    expect(isSensitiveActionTarget(
      { target: 'nav.approvals', title: '前往审批与放行', tip: '打开审批中心', action: 'click' },
      navApprovals,
    )).toBe(false);

    await act(async () => {
      executor.start([
        { target: 'reports.filter-currency', title: '选择结算币种', tip: '切币种', action: 'select', value: '结算人民币' },
        { target: 'finance.pick-inv', title: '选择待核销发票', tip: '勾选发票', action: 'select', value: 'INV-001 核销发票' },
      ]);
      await new Promise(r => setTimeout(r, 80));
    });
    expect(executor.getState().status).toBe('completed');
    expect(wrappedSel.value).toBe('CNY');
    expect(radioPicked).toBe(true);

    // Clicking nav.approvals fires click immediately (not blocked by confirm_gate)
    await act(async () => {
      executor.start([
        { target: 'nav.approvals', title: '前往审批与放行', tip: '打开审批中心', action: 'click' },
      ]);
      await new Promise(r => setTimeout(r, 40));
    });
    expect(navApprovalsClicked).toBe(1);
    extraHost.remove();

    executor.stop();
  });

  it('W5-B: resolves relative dates using Asia/Shanghai business day regardless of UTC boundary', () => {
    // 2026-12-31T17:30:00Z is already 2027-01-01 01:30 in Asia/Shanghai (UTC+8)
    const crossYearUtc = new Date('2026-12-31T17:30:00.000Z');
    expect(normalizeDateInputValue('今天', crossYearUtc)).toBe('2027-01-01');
    expect(normalizeDateInputValue('昨天', crossYearUtc)).toBe('2026-12-31');
    expect(normalizeDateInputValue('明天', crossYearUtc)).toBe('2027-01-02');
    expect(normalizeDateInputValue('月底', crossYearUtc)).toBe('2027-01-31');
    expect(normalizeDateInputValue('下月底', crossYearUtc)).toBe('2027-02-28');
    expect(normalizeDateInputValue('3天后', crossYearUtc)).toBe('2027-01-04');
    expect(normalizeDateInputValue('5月20日', crossYearUtc)).toBe('2027-05-20');
  });

  it('W6-B P0-1/P0-2/P0-3/P1-3/P2-3: cleanly exits unsaved stay, keeps continueAfterMount on discard, guards arbitrary clicks, fast-fails denied pages, and localizes errorMessage', async () => {
    const prevUrl = window.location.pathname + window.location.search;
    const root = document.createElement('div');
    root.className = 'mist-root';
    document.body.append(root);

    const makeUnsavedModal = (onDiscard?: () => void) => {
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
      discardBtn.addEventListener('click', () => {
        dlg.remove();
        onDiscard?.();
      });
      setBox(dlg, 360, 160, 100, 100);
      setBox(stayBtn, 100, 34, 120, 210);
      setBox(discardBtn, 120, 34, 240, 210);
      dlg.append(h2, stayBtn, discardBtn);
      return { dlg, stayBtn, discardBtn };
    };

    try {
      // 1) P0-1: Clicking 「继续编辑」 on unsaved dialog exits waiting_confirm cleanly (never deadlocks)
      window.history.replaceState(null, '', '/?view=orders/new');
      const stayModal = makeUnsavedModal();
      const stayExec = new UiAgentExecutor({
        stepDelayMs: 0,
        waitTimeoutMs: 120,
        getRoot: () => root,
        onNavigate: () => { document.body.append(stayModal.dlg); },
      });
      await act(async () => {
        stayExec.start([{ target: 'nav.crm', title: '客户管理', tip: '切页', action: 'navigate', value: 'crm', continueAfterMount: true }]);
        await new Promise(r => setTimeout(r, 30));
      });
      expect(stayExec.getState().status).toBe('waiting_confirm');
      await act(async () => {
        stayModal.stayBtn.click();
        await new Promise(r => setTimeout(r, 30));
      });
      expect(stayExec.getState().status).toBe('taken_over');
      expect(stayExec.getState().statusText).toBe('已留在当前页继续编辑');
      expect(stayExec.getState().shouldContinueAfterMount).toBe(false);

      // 2) P0-2: Clicking 「放弃更改离开」 closes dialog and navigates -> preserves shouldContinueAfterMount: true!
      window.history.replaceState(null, '', '/?view=orders/new');
      const discardModal = makeUnsavedModal(() => {
        window.history.replaceState(null, '', '/?view=crm');
      });
      const discardExec = new UiAgentExecutor({
        stepDelayMs: 0,
        waitTimeoutMs: 120,
        getRoot: () => root,
        onNavigate: () => { document.body.append(discardModal.dlg); },
      });
      await act(async () => {
        discardExec.start([{ target: 'nav.crm', title: '客户管理', tip: '切页', action: 'navigate', value: 'crm', continueAfterMount: true }]);
        await new Promise(r => setTimeout(r, 30));
      });
      expect(discardExec.getState().status).toBe('waiting_confirm');
      await act(async () => {
        discardModal.discardBtn.click();
        await new Promise(r => setTimeout(r, 40));
      });
      expect(discardExec.getState().status).toBe('completed');
      expect(discardExec.getState().shouldContinueAfterMount).toBe(true);

      // 3) P0-3: Regular click on field:取消 that spawns a new unsaved dialog is uniformly intercepted
      const cancelBtn = document.createElement('button');
      cancelBtn.type = 'button';
      cancelBtn.textContent = '取消';
      setBox(cancelBtn, 90, 34, 40, 40);
      const clickUnsaved = makeUnsavedModal();
      cancelBtn.addEventListener('click', () => { document.body.append(clickUnsaved.dlg); });
      root.append(cancelBtn);
      const clickExec = new UiAgentExecutor({ stepDelayMs: 0, waitTimeoutMs: 120, getRoot: () => root });
      await act(async () => {
        clickExec.start([{ target: 'field:取消', title: '取消', tip: '点取消', action: 'click' }]);
        await new Promise(r => setTimeout(r, 30));
      });
      expect(clickExec.getState().status).toBe('waiting_confirm');
      expect(clickExec.getState().currentStep?.target).toBe('unsaved.discard');
      await act(async () => {
        // Closing modal via unmount/X without discard also cleanly exits to taken_over
        clickUnsaved.dlg.remove();
        await new Promise(r => setTimeout(r, 30));
      });
      expect(clickExec.getState().status).toBe('taken_over');
      expect(clickExec.getState().statusText).toBe('已留在当前页继续编辑');
      cancelBtn.remove();

      // 4) P1-3: Fast-fail on unauthorized page via [data-ai-page-denied="true"] AND via onNavigate throw
      const deniedThrowExec = new UiAgentExecutor({
        stepDelayMs: 0,
        waitTimeoutMs: 120,
        getRoot: () => root,
        onNavigate: () => { throw new Error('当前账号没有查看该页面的权限'); },
      });
      await act(async () => {
        deniedThrowExec.start([{ target: 'nav.settings', title: '公司管理', tip: '跳转', action: 'navigate', value: 'settings' }]);
        await new Promise(r => setTimeout(r, 30));
      });
      expect(deniedThrowExec.getState().status).toBe('error');
      expect(deniedThrowExec.getState().statusText).toBe('当前账号没有查看该页面的权限');

      const deniedDom = document.createElement('div');
      deniedDom.setAttribute('data-ai-page-denied', 'true');
      deniedDom.textContent = '没有查看权限';
      setBox(deniedDom, 400, 120, 40, 40);
      const deniedDomExec = new UiAgentExecutor({
        stepDelayMs: 0,
        waitTimeoutMs: 5000,
        getRoot: () => root,
        onNavigate: () => {
          window.history.replaceState(null, '', '/?view=settings');
          root.append(deniedDom);
        },
      });
      await act(async () => {
        deniedDomExec.start([
          { target: 'nav.settings', title: '公司管理', tip: '跳转', action: 'navigate', value: 'settings' },
          { target: 'field:never-mounts', title: '不会出现', tip: '不应超时等待', action: 'click' },
        ]);
        await new Promise(r => setTimeout(r, 40));
      });
      expect(deniedDomExec.getState().status).toBe('error');
      expect(deniedDomExec.getState().statusText).toBe('当前账号没有查看该页面的权限');
      deniedDom.remove();

      // 5) P2-3: Chinese errorMessage when target is missing
      const missingExec = new UiAgentExecutor({ stepDelayMs: 0, waitTimeoutMs: 20, getRoot: () => root });
      await act(async () => {
        missingExec.start([{ target: 'field:不存在控件', title: '不存在', tip: '点', action: 'click' }]);
        await new Promise(r => setTimeout(r, 50));
      });
      expect(missingExec.getState().status).toBe('error');
      expect(missingExec.getState().errorMessage).toContain('未找到目标控件');
      expect(missingExec.getState().errorMessage).not.toContain('Target not found');
    } finally {
      root.remove();
      window.history.replaceState(null, '', prevUrl);
    }
  });

  it('W7-B2 P1-10 & P2-14: selects Segmented/Tabs/direct option buttons, fills Slider range input, and animates wrapped text input typing', async () => {
    const root = document.createElement('div');
    root.className = 'mist-root';
    document.body.append(root);

    // 1) Segmented control
    const segGroup = document.createElement('div');
    segGroup.className = 'mist-seg';
    segGroup.setAttribute('role', 'group');
    segGroup.setAttribute('aria-label', '视图模式');
    segGroup.dataset.aiGuide = 'orders.view-seg';
    const segClicks: string[] = [];
    const segBtns = ['全部', '进行中', '已归档'].map((label, idx) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.textContent = label;
      b.setAttribute('aria-pressed', idx === 0 ? 'true' : 'false');
      b.addEventListener('click', () => {
        segClicks.push(label);
        segBtns.forEach(item => item.setAttribute('aria-pressed', item === b ? 'true' : 'false'));
      });
      setBox(b, 72, 32, 20 + idx * 80, 20);
      return b;
    });
    segGroup.append(...segBtns);
    setBox(segGroup, 260, 36, 20, 20);

    // 2) Tabs control (including .mist-tab-count badge)
    const tabList = document.createElement('div');
    tabList.className = 'mist-tabs';
    tabList.setAttribute('role', 'tablist');
    tabList.dataset.aiGuide = 'orders.tabs';
    const tabClicks: string[] = [];
    const tabDefs = [{ label: '待审批', count: 12 }, { label: '已完成', count: 4 }];
    const tabBtns = tabDefs.map((def, idx) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.setAttribute('role', 'tab');
      b.setAttribute('aria-selected', idx === 0 ? 'true' : 'false');
      b.innerHTML = `${def.label}<span class="mist-tab-count">${def.count}</span>`;
      b.addEventListener('click', () => {
        tabClicks.push(def.label);
        tabBtns.forEach(item => item.setAttribute('aria-selected', item === b ? 'true' : 'false'));
      });
      setBox(b, 96, 36, 20 + idx * 100, 72);
      return b;
    });
    tabList.append(...tabBtns);
    setBox(tabList, 240, 38, 20, 72);

    // 3) Directly targeted single tab button
    tabBtns[1].dataset.aiGuide = 'orders.tab-done';

    // 4) Slider input[type="range"]
    const slider = document.createElement('input');
    slider.type = 'range';
    slider.min = '0';
    slider.max = '100';
    slider.value = '20';
    slider.dataset.aiGuide = 'qc.threshold';
    const sliderEvents: string[] = [];
    slider.addEventListener('input', () => sliderEvents.push(`input:${slider.value}`));
    slider.addEventListener('change', () => sliderEvents.push(`change:${slider.value}`));
    setBox(slider, 200, 20, 20, 128);

    // 5) Wrapped plain text input (.mist-field container with data-ai-guide)
    const fieldWrap = document.createElement('div');
    fieldWrap.className = 'mist-field';
    fieldWrap.dataset.aiGuide = 'order.remark';
    const innerInput = document.createElement('input');
    innerInput.type = 'text';
    const intermediateValues: string[] = [];
    innerInput.addEventListener('input', () => intermediateValues.push(innerInput.value));
    fieldWrap.append(innerInput);
    setBox(fieldWrap, 220, 36, 20, 168);
    setBox(innerInput, 220, 36, 20, 168);

    root.append(segGroup, tabList, slider, fieldWrap);

    try {
      const exec = new UiAgentExecutor({ stepDelayMs: 0, getRoot: () => root });
      await act(async () => {
        exec.start([
          { target: 'orders.view-seg', title: '切到进行中', tip: '筛选', action: 'select', value: '进行' },
          // 再次选择已选中的「进行中」应幂等跳过，不重复点击
          { target: 'orders.view-seg', title: '确认进行中', tip: '已选', action: 'select', value: '进行中' },
          { target: 'orders.tabs', title: '切到已完成页签', tip: '页签', action: 'select', value: '已完成' },
          { target: 'orders.tab-done', title: '直接选中已完成', tip: '已选', action: 'select', value: '已完成' },
          { target: 'qc.threshold', title: '设置阈值', tip: '滑杆', action: 'fill', value: '75' },
        ]);
        await new Promise(r => setTimeout(r, 40));
      });
      expect(exec.getState().status).toBe('completed');
      expect(segClicks).toEqual(['进行中']);
      expect(segBtns[1].getAttribute('aria-pressed')).toBe('true');
      expect(tabClicks).toEqual(['已完成']);
      expect(tabBtns[1].getAttribute('aria-selected')).toBe('true');
      expect(slider.value).toBe('75');
      expect(sliderEvents).toEqual(['input:75', 'change:75']);

      // P2-14: Wrapped input animates progressively when stepDelayMs > 0
      const typingExec = new UiAgentExecutor({ stepDelayMs: 25, getRoot: () => root });
      await act(async () => {
        typingExec.start([
          { target: 'order.remark', title: '填写备注', tip: '输入', action: 'fill', value: '优先安排打样' },
        ]);
        await new Promise(r => setTimeout(r, 700));
      });
      expect(typingExec.getState().status).toBe('completed');
      expect(innerInput.value).toBe('优先安排打样');
      expect(intermediateValues.length).toBeGreaterThan(1);
      expect(intermediateValues[0]).not.toBe('优先安排打样');
      expect(intermediateValues.at(-1)).toBe('优先安排打样');
    } finally {
      root.remove();
    }
  });

  it('W7-B2 Red Team P1-1/P1-2/P1-3/P2-6: enforces sensitive confirm_gate, disabled exact match, range min/max/step validation & non-deselectable segmented check', async () => {
    const root = document.createElement('div');
    document.body.appendChild(root);
    try {
      // P1-1: sensitive button inside role="group" must downgrade to confirm_gate
      const sensGroup = document.createElement('div');
      sensGroup.setAttribute('role', 'group');
      sensGroup.setAttribute('data-ai-guide', 'approval.actions');
      const sensBtn = document.createElement('button');
      sensBtn.type = 'submit';
      sensBtn.setAttribute('aria-pressed', 'false');
      sensBtn.textContent = '确认审批';
      let sensClicked = 0;
      sensBtn.addEventListener('click', () => { sensClicked += 1; });
      sensGroup.appendChild(sensBtn);
      root.appendChild(sensGroup);

      // P1-3: disabled exact option "进行中" must NOT fall back to substring "进行中订单"
      const disGroup = document.createElement('div');
      disGroup.setAttribute('role', 'group');
      disGroup.setAttribute('data-ai-guide', 'status.seg');
      const disBtn = document.createElement('button');
      disBtn.type = 'button';
      disBtn.disabled = true;
      disBtn.setAttribute('aria-pressed', 'false');
      disBtn.textContent = '进行中';
      const otherBtn = document.createElement('button');
      otherBtn.type = 'button';
      otherBtn.setAttribute('aria-pressed', 'false');
      otherBtn.textContent = '进行中订单';
      let otherClicked = 0;
      otherBtn.addEventListener('click', () => { otherClicked += 1; });
      disGroup.append(disBtn, otherBtn);
      root.appendChild(disGroup);

      // P1-2: Slider with min=0 max=100 step=10 rejects invalid/out-of-range/off-step values
      const slider = document.createElement('input');
      slider.type = 'range';
      slider.min = '0';
      slider.max = '100';
      slider.step = '10';
      slider.value = '50';
      slider.setAttribute('data-ai-guide', 'qc.step-slider');
      root.appendChild(slider);

      for (const el of [sensGroup, sensBtn, disGroup, disBtn, otherBtn, slider]) {
        el.getBoundingClientRect = () => ({ left: 10, top: 10, width: 120, height: 32, right: 130, bottom: 42, x: 10, y: 10, toJSON() {} } as DOMRect);
      }

      // 1) Sensitive group button downgrades to waiting_confirm & does NOT click
      const exec1 = new UiAgentExecutor({ stepDelayMs: 0, getRoot: () => root });
      await act(async () => {
        exec1.start([{ target: 'approval.actions', title: '确认审批', tip: '敏感按钮', action: 'select', value: '确认审批' }]);
        await new Promise(r => setTimeout(r, 30));
      });
      expect(exec1.getState().status).toBe('waiting_confirm');
      expect(exec1.getState().safetyDowngraded).toBe(true);
      expect(sensClicked).toBe(0);
      exec1.stop();

      // 2) Disabled exact match stops at waiting_confirm and never clicks substring neighbor
      const exec2 = new UiAgentExecutor({ stepDelayMs: 0, getRoot: () => root });
      await act(async () => {
        exec2.start([{ target: 'status.seg', title: '切状态', tip: '禁用项', action: 'select', value: '进行中' }]);
        await new Promise(r => setTimeout(r, 30));
      });
      expect(exec2.getState().status).toBe('waiting_confirm');
      expect(otherClicked).toBe(0);
      exec2.stop();

      // 3) Range rejects "abc", "999", "53" and accepts "60"
      for (const badVal of ['abc', '999', '53', '']) {
        const badExec = new UiAgentExecutor({ stepDelayMs: 0, getRoot: () => root });
        await act(async () => {
          badExec.start([{ target: 'qc.step-slider', title: '滑杆', tip: '校验', action: 'fill', value: badVal }]);
          await new Promise(r => setTimeout(r, 20));
        });
        expect(badExec.getState().status).toBe('error');
        expect(slider.value).toBe('50');
      }
      const okExec = new UiAgentExecutor({ stepDelayMs: 0, getRoot: () => root });
      await act(async () => {
        okExec.start([{ target: 'qc.step-slider', title: '滑杆', tip: '有效值', action: 'fill', value: '60' }]);
        await new Promise(r => setTimeout(r, 20));
      });
      expect(okExec.getState().status).toBe('completed');
      expect(slider.value).toBe('60');
    } finally {
      root.remove();
    }
  });

  it('clicks clickable DataTable order rows even when status pill text contains approval/payment words', async () => {
    const root = document.createElement('div');
    root.className = 'mist-root';
    document.body.appendChild(root);
    try {
      let opened = false;
      const row = document.createElement('div');
      row.className = 'mist-tr';
      row.setAttribute('role', 'row');
      row.setAttribute('data-clickable', 'true');
      row.textContent = 'SO-G-26-001 示例客户 待主单审批';
      row.addEventListener('click', () => { opened = true; });
      Object.defineProperty(row, 'getBoundingClientRect', {
        value: () => ({ left: 40, top: 100, width: 760, height: 44, right: 800, bottom: 144, x: 40, y: 100, toJSON: () => ({}) }),
      });
      root.appendChild(row);

      expect(isSensitiveElement(row)).toBe(false);
      const targets = scanVisibleGuideTargets(root);
      const rowTarget = targets.find(t => t.label.includes('SO-G-26-001'))!;
      expect(rowTarget).toBeDefined();

      const exec = new UiAgentExecutor({ stepDelayMs: 0, getRoot: () => root });
      await act(async () => {
        exec.start([{ target: rowTarget.key, title: '打开订单', tip: '进入订单详情', action: 'click' }]);
        await new Promise(r => setTimeout(r, 30));
      });
      expect(exec.getState().status).toBe('completed');
      expect(opened).toBe(true);
    } finally {
      root.remove();
    }
  });
});
