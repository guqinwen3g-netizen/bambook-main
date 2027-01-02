// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getAllByRole, getByLabelText, getByRole, queryByRole } from '@testing-library/dom';
import { MistRoot, ToastProvider } from '../../../../components/mist';
import { PageNavigationGuardContext, usePageNavigationController } from '../../../../components/mist/pageNavigation';
import { applyMistCommand, createMistState, type MistContext, type MistDev, type MistState, type MistVersion } from '../../../../server/src/shared/mistWorkspace';
import { ensureEnglishCatalogue, setInterfaceLanguage } from '../../../../services/interfaceLanguage';
import { Nav, type Route } from '../nav';

const bridge = vi.hoisted(() => ({
  w: null as any,
  permissions: new Set<string>(),
  allPermissions: true,
  user: { id: 'sales', displayName: 'Alex Lin', companyId: 'company-a' },
}));

vi.mock('../runtime/workspace', () => ({
  useMistWorkspace: () => bridge.w,
  useOptionalMistWorkspace: () => bridge.w ?? undefined,
}));

vi.mock('../runtime/auth', () => {
  const session = () => ({
    sessionKey: 'session-w34',
    user: bridge.user,
    hasPermission: (p: string) => (bridge.allPermissions ? true : bridge.permissions.has(p)),
    hasRole: () => false,
    canAccessView: () => true,
  });
  return {
    useMistSession: session,
    useOptionalMistSession: session,
  };
});

import { QuotationFeedbackPage } from '../pages/modules/QuotationFeedbackPage';
import { QuotationCostingPage } from '../pages/modules/QuotationCostingPage';
import { DevDetailPage } from '../pages/DevDetailPage';
import { DevCreatePage } from '../pages/DevCreatePage';
import { XiaozhuEmpty, greeting } from '../pages/modules/XiaozhuShell';
import { BusinessToolsPage } from '../pages/modules/BusinessToolsPage';
import { ProductionPage } from '../pages/ProductionPage';
import { PricingParamsPanel } from '../pages/modules/PricingParamsPanel';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
const HAS_ZH = /[\u4e00-\u9fff]/;

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function setFieldValue(el: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement, value: string) {
  act(() => {
    const proto =
      el.tagName === 'SELECT'
        ? HTMLSelectElement.prototype
        : el.tagName === 'TEXTAREA'
          ? HTMLTextAreaElement.prototype
          : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, 'value')!.set!.call(el, value);
    el.dispatchEvent(new Event(el.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true }));
    if (el.tagName !== 'SELECT') el.dispatchEvent(new Event('change', { bubbles: true }));
  });
}

function fillByLabel(container: HTMLElement, label: string, value: string) {
  const el = getByLabelText(container, label) as HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement;
  setFieldValue(el, value);
}

function fillFieldByMistLabel(container: HTMLElement, label: string, value: string) {
  const field = [...container.querySelectorAll('label')].find(
    (item) => item.querySelector('.mist-field-label')?.textContent?.replace('*', '').trim() === label,
  );
  const input = field?.querySelector('input,textarea,select') as
    | HTMLInputElement
    | HTMLTextAreaElement
    | HTMLSelectElement
    | null;
  expect(input, `field ${label}`).toBeTruthy();
  setFieldValue(input!, value);
}

async function clickButton(container: HTMLElement, name: string | RegExp, exact = true) {
  const buttons = getAllByRole(container, 'button', typeof name === 'string' ? { name, exact } : { name });
  await act(async () => {
    buttons[0].click();
  });
}

let host: HTMLDivElement;
let root: Root | undefined;
const go = vi.fn();

beforeEach(() => {
  localStorage.clear();
  setInterfaceLanguage('zh-CN');
  bridge.allPermissions = true;
  bridge.permissions = new Set();
  bridge.user = { id: 'sales', displayName: 'Alex Lin', companyId: 'company-a' };
  go.mockReset();
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  if (root) {
    await act(async () => {
      root!.unmount();
    });
  }
  root = undefined;
  host.remove();
  setInterfaceLanguage('zh-CN');
  localStorage.clear();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

function createDemoState(): { state: MistState; ctx: MistContext } {
  let seq = 0;
  const ctx: MistContext = {
    id: () => `w34-${++seq}`,
    now: '2026-10-14T08:00:00.000Z',
    actorId: 'sales',
    actorName: '测试业务员',
  };
  return { state: createMistState(ctx, 'demo'), ctx };
}

describe('Wave 34 Track 5: lock.current deadlock prevention', () => {
  it('QuotationFeedbackPage releases lock.current when route switches mid-save and mid-recover', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-10-14T08:00:00Z'));
    const { state, ctx } = createDemoState();
    const sentQuotes = state.market.quotations.filter((q) => q.status !== 'Draft');
    expect(sentQuotes.length).toBeGreaterThanOrEqual(2);
    const [q1, q2] = sentQuotes;

    let currentRoute: Route = { view: 'quotations', id: q1.id, section: 'feedback-new' };
    const firstRun = deferred<any>();
    let runCalls = 0;
    bridge.w = {
      state,
      workspace: { id: 'ws-1', revision: 1 },
      loading: false,
      saving: false,
      error: '',
      pending: null,
      recover: vi.fn(),
      refresh: vi.fn(),
      run: vi.fn((command: any) => {
        runCalls += 1;
        if (runCalls === 1) return firstRun.promise;
        const r = applyMistCommand(bridge.w.state, command, ctx);
        bridge.w.state = r.state;
        return Promise.resolve(r);
      }),
    };

    const renderPage = () =>
      act(() => {
        root!.render(
          <MistRoot>
            <Nav.Provider
              value={{
                route: currentRoute,
                go,
                theme: 'light',
                toggleTheme: vi.fn(),
                openPalette: vi.fn(),
                openAI: vi.fn(),
              }}
            >
              <QuotationFeedbackPage />
            </Nav.Provider>
          </MistRoot>,
        );
      });

    const fillFeedbackWizard = async () => {
      fillByLabel(host, '反馈类型', 'considering');
      fillByLabel(host, '反馈发生日期', '2026-10-14');
      fillByLabel(host, '反馈渠道', '视频会议');
      fillByLabel(host, '反馈人及身份', '采购经理');
      fillByLabel(host, '反馈事实与来源', '客户还在内部评审');
      await clickButton(host, '下一步');
      fillByLabel(host, '原因来源', 'unknown');
      fillByLabel(host, '原因说明与已知范围', '客户未说明具体原因');
      fillByLabel(host, '下一步动作', '一周后继续跟进');
      await clickButton(host, '下一步');
    };

    renderPage();
    await fillFeedbackWizard();
    // Kick off save #1 on q1 (in-flight)
    await clickButton(host, '确认追加反馈');
    expect(bridge.w.run).toHaveBeenCalledTimes(1);

    // Switch route to q2 while save #1 is still in-flight
    currentRoute = { view: 'quotations', id: q2.id, section: 'feedback-new' };
    renderPage();

    // Settle old save #1 (reject) after leaving q1; must not leak error or keep lock.current stuck
    await act(async () => {
      firstRun.reject(new Error('旧路由网络中断'));
      await Promise.resolve();
    });
    expect(host.textContent).not.toContain('旧路由网络中断');

    // Fill and save on q2 -> must succeed (lock.current is NOT deadlocked)
    await fillFeedbackWizard();
    await clickButton(host, '确认追加反馈');
    expect(bridge.w.run).toHaveBeenCalledTimes(2);
    expect(go).toHaveBeenCalledWith('quotations', q2.id, { section: 'feedback' });

    // Also test: mid-flight switch to q2, start save #2 on q2, then settle q1 -> must NOT clobber q2's lock/busy
    const runA = deferred<any>();
    const runB = deferred<any>();
    let overlapCalls = 0;
    bridge.w.run = vi.fn(() => {
      overlapCalls += 1;
      return overlapCalls === 1 ? runA.promise : runB.promise;
    });
    currentRoute = { view: 'quotations', id: q1.id, section: 'feedback-new' };
    renderPage();
    await fillFeedbackWizard();
    await clickButton(host, '确认追加反馈');
    expect(bridge.w.run).toHaveBeenCalledTimes(1);

    currentRoute = { view: 'quotations', id: q2.id, section: 'feedback-new' };
    renderPage();
    await fillFeedbackWizard();
    await clickButton(host, '确认追加反馈');
    expect(bridge.w.run).toHaveBeenCalledTimes(2);

    // Old q1 finishes while q2 is still in-flight -> q2 button must stay disabled (busy) and lock held
    await act(async () => {
      runA.reject(new Error('旧单超时'));
      await Promise.resolve();
    });
    const submitOnQ2 = getAllByRole(host, 'button', { name: '确认追加反馈', exact: true })[0] as HTMLButtonElement;
    expect(submitOnQ2.disabled).toBe(true);
    await act(async () => {
      runB.resolve({ result: { id: q2.id, feedbackId: 'fb-q2-done' } });
      await Promise.resolve();
    });

    // Also test recover() mid-flight route switch
    const firstRecover = deferred<any>();
    let recoverCalls = 0;
    bridge.w.pending = {
      kind: 'command',
      command: { type: 'market.quotation.feedback.add', payload: { quotationId: q1.id } },
    };
    bridge.w.recover = vi.fn(() => {
      recoverCalls += 1;
      if (recoverCalls === 1) return firstRecover.promise;
      return Promise.resolve({ result: { id: q1.id, feedbackId: 'fb-recovered' } });
    });
    currentRoute = { view: 'quotations', id: q1.id, section: 'feedback-new' };
    renderPage();
    await clickButton(host, '核对原请求');
    expect(bridge.w.recover).toHaveBeenCalledTimes(1);

    // Switch away to q2 then settle first recover, then switch back to q1
    currentRoute = { view: 'quotations', id: q2.id, section: 'feedback-new' };
    renderPage();
    await act(async () => {
      firstRecover.reject(new Error('旧核对超时'));
      await Promise.resolve();
    });
    currentRoute = { view: 'quotations', id: q1.id, section: 'feedback-new' };
    renderPage();
    await clickButton(host, '核对原请求');
    expect(bridge.w.recover).toHaveBeenCalledTimes(2);
  });

  it('QuotationCostingPage releases lock.current when route switches mid-save and mid-recover', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-10-14T08:00:00Z'));
    const { state, ctx } = createDemoState();
    const draftQuote = state.market.quotations.find(
      (q) => q.status === 'Draft' && q.approval?.status !== 'pending' && !q.convertedOrderId && q.lines.length >= 1,
    ) ?? state.market.quotations.find((q) => q.status === 'Draft' && q.lines.length >= 1)!;
    expect(draftQuote).toBeTruthy();
    delete draftQuote.approval;
    delete draftQuote.convertedOrderId;
    draftQuote.costingSnapshots = [];
    // Ensure at least two lines to switch between
    if (draftQuote.lines.length < 2) {
      draftQuote.lines.push({
        ...structuredClone(draftQuote.lines[0]),
        id: 'line-w34-2',
        style: 'ST-W34-2',
      });
    }
    const [line1, line2] = draftQuote.lines;
    const supplier = state.market.suppliers[0]!;

    let currentRoute: Route = { view: 'quotations', id: draftQuote.id, section: `costing:${line1.id}` };
    const firstRun = deferred<any>();
    let runCalls = 0;
    bridge.w = {
      state,
      workspace: { id: 'ws-1', revision: 1 },
      loading: false,
      saving: false,
      error: '',
      pending: null,
      recover: vi.fn(),
      refresh: vi.fn(),
      run: vi.fn((command: any) => {
        runCalls += 1;
        if (runCalls === 1) return firstRun.promise;
        const r = applyMistCommand(bridge.w.state, command, ctx);
        bridge.w.state = r.state;
        return Promise.resolve(r);
      }),
    };

    const renderPage = () =>
      act(() => {
        root!.render(
          <MistRoot>
            <Nav.Provider
              value={{
                route: currentRoute,
                go,
                theme: 'light',
                toggleTheme: vi.fn(),
                openPalette: vi.fn(),
                openAI: vi.fn(),
              }}
            >
              <QuotationCostingPage />
            </Nav.Provider>
          </MistRoot>,
        );
      });

    const fillCostingAndGoStep2 = async () => {
      fillByLabel(host, '适用规格', '软件验收 150cm');
      fillByLabel(host, '来源日期', '2026-10-14');
      fillByLabel(host, '来源供应商', supplier.id);
      fillByLabel(host, '供应商成品单价', '12');
      fillByLabel(host, '来源交付与费用包含条件', '软件验收 FOB 包含加工包装，不含运输');
      fillByLabel(host, '成本来源依据', '供应商确认单价');
      await clickButton(host, '下一步');
      fillByLabel(host, '目标百分比', '25');
      fillByLabel(host, '人工拟报价', '16');
      fillByLabel(host, '本次报价策略依据', '常规标准毛利');
      await clickButton(host, '下一步');
    };

    renderPage();
    await fillCostingAndGoStep2();
    await clickButton(host, '保存核算');
    expect(bridge.w.run).toHaveBeenCalledTimes(1);

    // Switch to line2 while line1 save is in-flight
    currentRoute = { view: 'quotations', id: draftQuote.id, section: `costing:${line2.id}` };
    renderPage();

    // Settle line1 request after route switch
    await act(async () => {
      firstRun.reject(new Error('旧核算请求失败'));
      await Promise.resolve();
    });
    expect(host.textContent).not.toContain('旧核算请求失败');

    // Fill and save on line2 -> must succeed without deadlock
    await fillCostingAndGoStep2();
    await clickButton(host, '保存核算');
    expect(bridge.w.run).toHaveBeenCalledTimes(2);
    expect(host.querySelector('.mist-wizard')).toBeNull();

    // Verify recover() also never deadlocks across route switch
    const firstRecover = deferred<any>();
    let recoverCalls = 0;
    bridge.w.pending = {
      kind: 'command',
      command: { type: 'market.quotation.costing.save', payload: { quotationId: draftQuote.id, lineId: line1.id } },
    };
    bridge.w.recover = vi.fn(() => {
      recoverCalls += 1;
      if (recoverCalls === 1) return firstRecover.promise;
      return Promise.resolve({ result: { id: draftQuote.id, lineId: line1.id, snapshotId: 'snap-recovered' } });
    });
    currentRoute = { view: 'quotations', id: draftQuote.id, section: `costing:${line1.id}` };
    renderPage();
    await clickButton(host, '核对原请求');
    expect(bridge.w.recover).toHaveBeenCalledTimes(1);

    currentRoute = { view: 'quotations', id: draftQuote.id, section: `costing:${line2.id}` };
    renderPage();
    await act(async () => {
      firstRecover.reject(new Error('旧核算核对失败'));
      await Promise.resolve();
    });
    currentRoute = { view: 'quotations', id: draftQuote.id, section: `costing:${line1.id}` };
    renderPage();
    await clickButton(host, '核对原请求');
    expect(bridge.w.recover).toHaveBeenCalledTimes(2);
  });
});

describe('Wave 34 Track 5: unsaved leave guards', () => {
  it('QuotationFeedbackPage guards dirty edits, allows clean/reverted exits, restores on failure, and releases on save', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-10-14T08:00:00Z'));
    const { state, ctx } = createDemoState();
    const quote = state.market.quotations.find((q) => q.status !== 'Draft')!;
    const currentRoute: Route = { view: 'quotations', id: quote.id, section: 'feedback-new' };

    let shouldFail = true;
    bridge.w = {
      state,
      workspace: { id: 'ws-1', revision: 1 },
      loading: false,
      saving: false,
      error: '',
      pending: null,
      recover: vi.fn(),
      refresh: vi.fn(),
      run: vi.fn(async (command: any) => {
        if (shouldFail) throw new Error('暂存拒绝');
        const r = applyMistCommand(bridge.w.state, command, ctx);
        bridge.w.state = r.state;
        return r;
      }),
    };

    let navAttempt!: (fn: () => void) => void;
    function Harness() {
      const nav = usePageNavigationController();
      navAttempt = nav.attempt;
      return (
        <MistRoot>
          <PageNavigationGuardContext.Provider value={nav.register}>
            <Nav.Provider
              value={{
                route: currentRoute,
                go,
                theme: 'light',
                toggleTheme: vi.fn(),
                openPalette: vi.fn(),
                openAI: vi.fn(),
              }}
            >
              <QuotationFeedbackPage />
            </Nav.Provider>
          </PageNavigationGuardContext.Provider>
        </MistRoot>
      );
    }

    await act(async () => root!.render(<Harness />));

    // Clean state: no prompt on beforeunload or navigation
    const cleanUnload = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(cleanUnload);
    expect(cleanUnload.defaultPrevented).toBe(false);
    const navClean = vi.fn();
    await act(async () => navAttempt(navClean));
    expect(navClean).toHaveBeenCalledTimes(1);

    // Edit field -> dirty -> blocks beforeunload, navigation, and Back button
    fillByLabel(host, '反馈人及身份', '客户采购总监');
    const dirtyUnload = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(dirtyUnload);
    expect(dirtyUnload.defaultPrevented).toBe(true);

    const navBlocked = vi.fn();
    await act(async () => navAttempt(navBlocked));
    expect(navBlocked).not.toHaveBeenCalled();
    const dlg = getByRole(document.body, 'dialog', { name: '离开此页面？' });
    await clickButton(dlg, '继续编辑');
    expect(queryByRole(document.body, 'dialog', { name: '离开此页面？' })).toBeNull();

    // Clear back to initial value -> clean again
    fillByLabel(host, '反馈人及身份', '');
    const revertedUnload = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(revertedUnload);
    expect(revertedUnload.defaultPrevented).toBe(false);

    // Fill complete feedback -> failed save restores guard, successful save releases guard
    fillByLabel(host, '反馈类型', 'considering');
    fillByLabel(host, '反馈发生日期', '2026-10-14');
    fillByLabel(host, '反馈渠道', '视频会议');
    fillByLabel(host, '反馈人及身份', '客户采购总监');
    fillByLabel(host, '反馈事实与来源', '客户还在比较方案');
    await clickButton(host, '下一步');
    fillByLabel(host, '原因来源', 'unknown');
    fillByLabel(host, '原因说明与已知范围', '客户未说明原因');
    fillByLabel(host, '下一步动作', '下周继续跟进');
    await clickButton(host, '下一步');

    await clickButton(host, '确认追加反馈');
    expect(host.textContent).toContain('暂存拒绝');
    // Still guarded after failure
    await clickButton(host, '返回报价');
    const afterFailDlg = getByRole(document.body, 'dialog', { name: '离开此页面？' });
    expect(go).not.toHaveBeenCalled();
    await clickButton(afterFailDlg, '继续编辑');

    // Now succeed -> releases guard and navigates to feedback history
    shouldFail = false;
    await clickButton(host, '确认追加反馈');
    expect(go).toHaveBeenCalledWith('quotations', quote.id, { section: 'feedback' });
    expect(queryByRole(document.body, 'dialog', { name: '离开此页面？' })).toBeNull();

    // Clean-state recover() mid-flight switch to another quote must NOT poison unsaved guard on the new quote
    const { state: state2 } = createDemoState();
    const [rq1, rq2] = state2.market.quotations.filter((q) => q.status !== 'Draft');
    const pendingRecover = deferred<any>();
    let rRoute: Route = { view: 'quotations', id: rq1.id, section: 'feedback-new' };
    bridge.w = {
      state: state2,
      workspace: { id: 'ws-1', revision: 1 },
      loading: false,
      saving: false,
      error: '',
      pending: {
        kind: 'command',
        command: { type: 'market.quotation.feedback.add', payload: { quotationId: rq1.id } },
      },
      recover: vi.fn(() => pendingRecover.promise),
      refresh: vi.fn(),
      run: vi.fn(),
    };
    let recoverNavAttempt!: (fn: () => void) => void;
    function RecoverHarness() {
      const nav = usePageNavigationController();
      recoverNavAttempt = nav.attempt;
      return (
        <MistRoot>
          <PageNavigationGuardContext.Provider value={nav.register}>
            <Nav.Provider
              value={{
                route: rRoute,
                go,
                theme: 'light',
                toggleTheme: vi.fn(),
                openPalette: vi.fn(),
                openAI: vi.fn(),
              }}
            >
              <QuotationFeedbackPage />
            </Nav.Provider>
          </PageNavigationGuardContext.Provider>
        </MistRoot>
      );
    }
    await act(async () => root!.render(<RecoverHarness />));
    // Clean state (dirty === false) -> click recover
    await clickButton(host, '核对原请求');
    expect(bridge.w.recover).toHaveBeenCalledTimes(1);
    // Switch mid-flight to rq2 and clear pending so rq2 inputs are enabled
    bridge.w.pending = null;
    rRoute = { view: 'quotations', id: rq2.id, section: 'feedback-new' };
    await act(async () => root!.render(<RecoverHarness />));
    await act(async () => {
      pendingRecover.reject(new Error('旧单核对超时'));
      await Promise.resolve();
    });
    // Edit on rq2 -> unsaved guard MUST still intercept leave!
    fillByLabel(host, '反馈人及身份', '新报价采购经理');
    const blockedAfterRecoverNav = vi.fn();
    await act(async () => recoverNavAttempt(blockedAfterRecoverNav));
    expect(blockedAfterRecoverNav).not.toHaveBeenCalled();
    const rq2Dlg = getByRole(document.body, 'dialog', { name: '离开此页面？' });
    await clickButton(rq2Dlg, '继续编辑');
  });

  it('QuotationCostingPage clean-state recover() mid-flight switch does not poison unsaved guard on the next line', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-10-14T08:00:00Z'));
    const { state } = createDemoState();
    const draftQuote =
      state.market.quotations.find(
        (q) => q.status === 'Draft' && q.approval?.status !== 'pending' && !q.convertedOrderId && q.lines.length >= 1,
      ) ?? state.market.quotations.find((q) => q.status === 'Draft' && q.lines.length >= 1)!;
    delete draftQuote.approval;
    delete draftQuote.convertedOrderId;
    draftQuote.costingSnapshots = [];
    if (draftQuote.lines.length < 2) {
      draftQuote.lines.push({ ...structuredClone(draftQuote.lines[0]), id: 'line-rec-2', style: 'ST-REC-2' });
    }
    const [line1, line2] = draftQuote.lines;
    const pendingRecover = deferred<any>();
    let cRoute: Route = { view: 'quotations', id: draftQuote.id, section: `costing:${line1.id}` };
    bridge.w = {
      state,
      workspace: { id: 'ws-1', revision: 1 },
      loading: false,
      saving: false,
      error: '',
      pending: {
        kind: 'command',
        command: { type: 'market.quotation.costing.save', payload: { quotationId: draftQuote.id, lineId: line1.id } },
      },
      recover: vi.fn(() => pendingRecover.promise),
      refresh: vi.fn(),
      run: vi.fn(),
    };
    let navAttempt!: (fn: () => void) => void;
    function CostingRecoverHarness() {
      const nav = usePageNavigationController();
      navAttempt = nav.attempt;
      return (
        <MistRoot>
          <PageNavigationGuardContext.Provider value={nav.register}>
            <Nav.Provider
              value={{
                route: cRoute,
                go,
                theme: 'light',
                toggleTheme: vi.fn(),
                openPalette: vi.fn(),
                openAI: vi.fn(),
              }}
            >
              <QuotationCostingPage />
            </Nav.Provider>
          </PageNavigationGuardContext.Provider>
        </MistRoot>
      );
    }
    await act(async () => root!.render(<CostingRecoverHarness />));
    // Clean state (dirty === false) -> click recover
    await clickButton(host, '核对原请求');
    expect(bridge.w.recover).toHaveBeenCalledTimes(1);
    // Switch mid-flight to line2 and clear pending so line2 can be edited
    bridge.w.pending = null;
    cRoute = { view: 'quotations', id: draftQuote.id, section: `costing:${line2.id}` };
    await act(async () => root!.render(<CostingRecoverHarness />));
    await act(async () => {
      pendingRecover.reject(new Error('旧核算核对中断'));
      await Promise.resolve();
    });
    // Edit on line2 -> unsaved guard MUST still intercept leave!
    fillByLabel(host, '成本来源依据', '新条目实测成本依据');
    const blockedNav = vi.fn();
    await act(async () => navAttempt(blockedNav));
    expect(blockedNav).not.toHaveBeenCalled();
    const dlg = getByRole(document.body, 'dialog', { name: '离开此页面？' });
    await clickButton(dlg, '继续编辑');
  });

  it('DevDetailPage guards unsaved inline confirmation edits across version switch and back, and releases after submit', async () => {
    const dev: MistDev = {
      id: 'dev-w34',
      code: 'DEV-W34',
      name: '双面羊绒大衣',
      style: 'ST-W34',
      owner: '业务员',
      customer: '客户甲',
      customerId: 'cust-1',
      due: '2026-10-30',
      dueRel: '待交付',
      stage: 3,
      state: '待确认',
      tone: 'accent',
      ver: 'R1-A-1',
      fac: 2,
      img: 'coat',
      factory: '工厂甲',
      sample: 'SP-A',
      fabric: '羊绒',
      goal: '测试确认守卫',
      currentVersionId: 'va',
      versionIds: ['va', 'vb'],
      values: { name: '双面羊绒大衣', style: 'ST-W34', sizeBase: 'M', factories: ['sup-a', 'sup-b'] } as any,
      fileIds: [],
      createdAt: '2026-10-13T00:00:00Z',
      updatedAt: '2026-10-13T00:00:00Z',
    };
    const mkVersion = (id: string, label: string): MistVersion => ({
      id,
      devId: 'dev-w34',
      label,
      factory: `工厂 ${label}`,
      factoryId: `sup-${id}`,
      sample: `SP-${id}`,
      sampleQuantity: 2,
      size: 'M',
      fabric: '羊绒',
      img: 'coat',
      fileIds: [],
      returnedAt: '2026-10-12T00:00:00Z',
      qc: {
        result: 'pass',
        reviewer: '评审员',
        reviewedAt: '2026-10-12T01:00:00Z',
        report: `QC-${id}`,
        opinion: '通过',
      },
      confirmations: [],
      archivedAt: null,
      note: '',
    });
    bridge.w = {
      state: {
        devs: [dev],
        versions: [mkVersion('va', 'R1-A-1'), mkVersion('vb', 'R2-B-1')],
        files: [],
        events: [],
        orders: [],
        settings: { profileName: '业务员' },
      },
      workspace: { id: 'ws-1', revision: 1 },
      loading: false,
      saving: false,
      error: '',
      pending: null,
      run: vi.fn(async () => ({ requestId: 'ok', revision: 2, result: { devId: 'dev-w34' } })),
      uploadFile: vi.fn(),
      downloadFile: vi.fn(),
      refresh: vi.fn(),
    };

    let navAttempt!: (fn: () => void) => void;
    function Harness() {
      const nav = usePageNavigationController();
      navAttempt = nav.attempt;
      return (
        <MistRoot>
          <ToastProvider>
            <PageNavigationGuardContext.Provider value={nav.register}>
              <Nav.Provider
                value={{
                  route: { view: 'development/detail', id: 'dev-w34', versionId: 'va' },
                  go: (...args: Parameters<typeof go>) => nav.attempt(() => go(...args)),
                  theme: 'light',
                  toggleTheme: vi.fn(),
                  openPalette: vi.fn(),
                  openAI: vi.fn(),
                }}
              >
                <DevDetailPage />
              </Nav.Provider>
            </PageNavigationGuardContext.Provider>
          </ToastProvider>
        </MistRoot>
      );
    }

    await act(async () => root!.render(<Harness />));

    // Clean state: switching version is NOT blocked
    await clickButton(host, 'R2-B-1');
    expect(queryByRole(document.body, 'dialog', { name: '离开此页面？' })).toBeNull();
    expect(go).toHaveBeenCalledWith('development/detail', 'dev-w34', { versionId: 'vb' });
    go.mockReset();

    // Edit confirmation form on vb -> version switch and back are blocked
    fillFieldByMistLabel(host, '实际确认人', 'Emma Clarke');
    fillFieldByMistLabel(host, '确认依据', '邮件确认 2026-10-14');

    const dirtyUnload = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(dirtyUnload);
    expect(dirtyUnload.defaultPrevented).toBe(true);

    // Attempt to switch version -> intercepted
    await clickButton(host, 'R1-A-1');
    const verDlg = getByRole(document.body, 'dialog', { name: '离开此页面？' });
    expect(go).not.toHaveBeenCalled();
    await clickButton(verDlg, '继续编辑');
    expect(queryByRole(document.body, 'dialog', { name: '离开此页面？' })).toBeNull();

    // Attempt to leave via BackLink -> intercepted
    await clickButton(host, '开发与寻样');
    const backDlg = getByRole(document.body, 'dialog', { name: '离开此页面？' });
    expect(go).not.toHaveBeenCalled();
    await clickButton(backDlg, '继续编辑');

    // Attempt in-app nav -> intercepted
    const navCb = vi.fn();
    await act(async () => navAttempt(navCb));
    expect(navCb).not.toHaveBeenCalled();
    await clickButton(getByRole(document.body, 'dialog', { name: '离开此页面？' }), '继续编辑');

    // Submit confirmation -> releases guard so version switch / back proceed without prompting
    await clickButton(host, '保存确认');
    await clickButton(document.body, '确认提交');
    expect(bridge.w.run).toHaveBeenCalledWith(expect.objectContaining({ type: 'development.confirm' }), { expectedRevision: 1 });

    await clickButton(host, 'R1-A-1');
    expect(queryByRole(document.body, 'dialog', { name: '离开此页面？' })).toBeNull();
    expect(go).toHaveBeenCalledWith('development/detail', 'dev-w34', { versionId: 'va' });
    go.mockReset();

    // Regression #1: Save draft (dirty -> false) -> Save confirm (false -> false) -> Edit again -> MUST still block leave!
    fillFieldByMistLabel(host, '实际确认人', 'Oliver Grant');
    fillFieldByMistLabel(host, '确认依据', '微信确认记录');
    await clickButton(host, '存为草稿');
    expect(bridge.w.run).toHaveBeenCalledWith(expect.objectContaining({ type: 'development.saveConfirmationDraft' }), { expectedRevision: 2 });
    // Confirm while clean (dirty === false) must NOT poison suppressedRef
    await clickButton(host, '保存确认');
    await clickButton(document.body, '确认提交');
    // Edit again after clean-state confirm -> guard must intercept both back and in-app nav
    fillFieldByMistLabel(host, '需求方原文', '补充修改要求');
    const unloadAfterCleanConfirm = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(unloadAfterCleanConfirm);
    expect(unloadAfterCleanConfirm.defaultPrevented).toBe(true);
    await clickButton(host, '开发与寻样');
    const guardAfterCleanConfirm = getByRole(document.body, 'dialog', { name: '离开此页面？' });
    expect(go).not.toHaveBeenCalled();
    await clickButton(guardAfterCleanConfirm, '继续编辑');

    // Regression #2A: Dirty state + revise -> must NOT swallow go(...) route sync to new version
    bridge.w.run = vi.fn(async (cmd: any) => {
      if (cmd.type === 'development.revise') {
        bridge.w.state.versions.push(mkVersion('vc', 'R1-A-2'));
        bridge.w.state.devs[0].versionIds.push('vc');
        return { requestId: 'rev-ok', revision: 3, result: { devId: 'dev-w34', versionId: 'vc' } };
      }
      return { requestId: 'ok', revision: 3, result: { devId: 'dev-w34' } };
    });
    await clickButton(host, '更多');
    await clickButton(document.body, '基于本版发起修改');
    const reviseDialog = getByRole(document.body, 'dialog', { name: /发起新一版/ });
    const noteBox = reviseDialog.querySelector('textarea') as HTMLTextAreaElement;
    setFieldValue(noteBox, '领口收窄 0.5cm');
    await clickButton(reviseDialog, '建立新版本');
    expect(go).toHaveBeenCalledWith('development/detail', 'dev-w34', { versionId: 'vc' });
    expect(queryByRole(document.body, 'dialog', { name: '离开此页面？' })).toBeNull();

    // Regression #2B: Version with qcDecision hides confirmation form -> never triggers false-positive guard
    go.mockReset();
    bridge.w.state.versions[0].qcDecision = { kind: 'abandon', note: '工艺不符', at: '2026-10-14T01:00:00Z', actor: '业务员' };
    await act(async () => root!.render(<Harness />));
    const navAbandon = vi.fn();
    await act(async () => navAttempt(navAbandon));
    expect(navAbandon).toHaveBeenCalledTimes(1);
    expect(queryByRole(document.body, 'dialog', { name: '离开此页面？' })).toBeNull();
  });

  it('DevCreatePage marks dirty when switching fabric sample mode and blocks unsaved leave', async () => {
    const { state } = createDemoState();
    bridge.w = {
      state,
      workspace: { id: 'ws-1', revision: 1 },
      loading: false,
      saving: false,
      error: '',
      pending: null,
      run: vi.fn(),
      uploadFile: vi.fn(),
      downloadFile: vi.fn(),
      recover: vi.fn(),
    };

    let navAttempt!: (fn: () => void) => void;
    function Harness() {
      const nav = usePageNavigationController();
      navAttempt = nav.attempt;
      return (
        <MistRoot>
          <ToastProvider>
            <PageNavigationGuardContext.Provider value={nav.register}>
              <Nav.Provider
                value={{
                  route: { view: 'development/new', section: 'fabric' },
                  go,
                  theme: 'light',
                  toggleTheme: vi.fn(),
                  openPalette: vi.fn(),
                  openAI: vi.fn(),
                }}
              >
                <DevCreatePage />
              </Nav.Provider>
            </PageNavigationGuardContext.Provider>
          </ToastProvider>
        </MistRoot>
      );
    }

    await act(async () => root!.render(<Harness />));

    // Jump straight to step '工厂与计划' while still clean
    await clickButton(host, /工厂与计划/, false);
    const cleanUnload = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(cleanUnload);
    expect(cleanUnload.defaultPrevented).toBe(false);

    // Switch sample mode from parallel to staged -> must call setDirty(true)
    const stagedOption = [...host.querySelectorAll('button, [role="radio"]')].find((el) =>
      /分段委外/.test(el.textContent || ''),
    ) as HTMLElement | undefined;
    expect(stagedOption).toBeTruthy();
    await act(async () => {
      stagedOption!.click();
    });

    const dirtyUnload = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(dirtyUnload);
    expect(dirtyUnload.defaultPrevented).toBe(true);

    const blockedNav = vi.fn();
    await act(async () => navAttempt(blockedNav));
    expect(blockedNav).not.toHaveBeenCalled();
    expect(getByRole(document.body, 'dialog', { name: '离开未保存的开发案？' })).toBeTruthy();
  });
});

describe('Wave 34 Track 5: W33-NEW-1..3 English zero-remnant rendering', () => {
  beforeEach(async () => {
    await ensureEnglishCatalogue();
    setInterfaceLanguage('en-US');
  });

  it('W33-NEW-1: XiaozhuShell localizes greeting part and default operator name separately and reacts to locale changes', async () => {
    // UTC 01:00 = CST 09:00 (morning); UTC 04:00 = CST 12:00 (noon); UTC 13:00 = CST 21:00 (evening)
    expect(greeting('Alex Lin', new Date('2026-10-14T01:00:00Z'))).toBe('Good morning, Alex Lin');
    expect(greeting('本地操作员', new Date('2026-10-14T01:00:00Z'))).toBe('Good morning, Local Operator');
    expect(greeting('Alex Lin', new Date('2026-10-14T04:00:00Z'))).toBe('Good afternoon, Alex Lin');
    expect(greeting('Alex Lin', new Date('2026-10-14T13:00:00Z'))).toBe('Good evening, Alex Lin');
    expect(greeting(undefined, new Date('2026-10-14T01:00:00Z'))).toBe('Good morning');

    // Verify XiaozhuEmpty renders English with zero CJK and updates live on language switch
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-10-14T01:00:00Z'));
    setInterfaceLanguage('zh-CN');
    await act(async () => {
      root!.render(
        <MistRoot>
          <XiaozhuEmpty name="本地操作员" suggestions={['根据当前事实建议下一步']} onPick={() => {}}>
            <div />
          </XiaozhuEmpty>
        </MistRoot>,
      );
    });
    expect(host.querySelector('h2')?.textContent).toBe('早上好，本地操作员');

    await act(async () => {
      setInterfaceLanguage('en-US');
    });
    expect(host.querySelector('h2')?.textContent).toBe('Good morning, Local Operator');
    expect(HAS_ZH.test(host.textContent || '')).toBe(false);
  });

  it('W33-NEW-2: BusinessToolsPage & BusinessCalculators render all empty prompts, yarn units, and FX labels in English with zero CJK', async () => {
    bridge.w = {
      state: {
        fxPeriodRates: [{ currency: 'USD', month: '2026-10', rate: '7.12' }],
      },
      workspace: { id: 'ws-1', revision: 1 },
      loading: false,
      saving: false,
      error: '',
      pending: null,
      run: vi.fn(),
    };

    await act(async () => {
      root!.render(
        <MistRoot>
          <Nav.Provider
            value={{
              route: { view: 'business-tools' },
              go,
              theme: 'light',
              toggleTheme: vi.fn(),
              openPalette: vi.fn(),
              openAI: vi.fn(),
            }}
          >
            <BusinessToolsPage />
          </Nav.Provider>
        </MistRoot>,
      );
    });

    expect(host.textContent).toContain('Enter a non-negative length');
    expect(host.textContent).toContain('Enter L/W/H and a whole number of cartons');
    expect(host.textContent).toContain('Enter either fabric weight');
    expect(host.textContent).toContain('Enter a yarn count greater than 0');
    expect(host.textContent).toContain('Enter an amount');
    expect(host.textContent).toContain('Cotton count (Ne)');
    expect(HAS_ZH.test(host.textContent || ''), host.textContent || '').toBe(false);

    // Enter yarn count and FX amount -> computed labels must also be 100% English
    fillByLabel(host, 'Yarn count', '40');
    fillByLabel(host, 'Foreign amount', '100');
    expect(host.textContent).toContain('Metric count (Nm)');
    expect(host.textContent).toContain('Denier (D)');
    expect(host.textContent).toContain('CNY equivalent');
    expect(host.textContent).toContain('7.12 (end of 2026-10)');
    expect(HAS_ZH.test(host.textContent || ''), host.textContent || '').toBe(false);
  });

  it('W33-NEW-3: ProductionPage kanban columns & quantity units and PricingParamsPanel render 100% English with zero CJK', async () => {
    const { state } = createDemoState();
    // Ensure English item/factory names so zero CJK check validates UI chrome cleanly
    for (const order of state.orders) {
      order.customer = 'Cedar & Crown';
    }
    for (const line of state.orderLines) {
      line.name = 'Wool Coat';
      line.style = 'CC-100';
    }
    state.productions = [
      {
        id: 'p-garment-1',
        code: 'PROD-G-001',
        orderId: state.orders.find((o) => o.type === 'garment')!.id,
        lineId: state.orderLines.find((l) => l.orderId === state.orders.find((o) => o.type === 'garment')!.id)!.id,
        order: state.orders.find((o) => o.type === 'garment')!.code,
        name: 'Wool Coat',
        factory: 'North Garment',
        qty: 600,
        due: '2026-11-20',
        pct: 35,
        img: 'coat',
        col: 'cut',
      },
      {
        id: 'p-fabric-1',
        code: 'PROD-F-001',
        orderId: state.orders.find((o) => o.type === 'fabric')!.id,
        lineId: state.orderLines.find((l) => l.orderId === state.orders.find((o) => o.type === 'fabric')!.id)!.id,
        order: state.orders.find((o) => o.type === 'fabric')!.code,
        name: 'Wool Twill',
        factory: 'East Mill',
        qty: 1200,
        due: '2026-11-25',
        pct: 50,
        img: 'fabric',
        col: 'sew',
      },
    ];
    const garmentLine = state.orderLines.find((l) => l.id === state.productions[0].lineId)!;
    garmentLine.unit = '件';
    const fabricLine = state.orderLines.find((l) => l.id === state.productions[1].lineId)!;
    fabricLine.unit = '米';
    state.fulfillment.productionFacts = [];
    state.fulfillment.qcTasks = [];
    state.platform.pricingParams = [];

    bridge.w = {
      state,
      workspace: { id: 'ws-1', revision: 1 },
      loading: false,
      saving: false,
      error: '',
      pending: null,
      run: vi.fn(),
      refresh: vi.fn(),
    };

    // 1. ProductionPage garment board
    await act(async () => {
      root!.render(
        <MistRoot>
          <ToastProvider>
            <Nav.Provider
              value={{
                route: { view: 'production-board' },
                go,
                theme: 'light',
                toggleTheme: vi.fn(),
                openPalette: vi.fn(),
                openAI: vi.fn(),
              }}
            >
              <ProductionPage />
            </Nav.Provider>
          </ToastProvider>
        </MistRoot>,
      );
    });

    const garmentHeaders = [...host.querySelectorAll('.mist-kb-h')].map((el) => el.textContent?.replace(/\d+$/, '').trim());
    expect(garmentHeaders).toEqual(['Cutting', 'Sewing', 'Finishing and packing', 'Final QC', 'Completed']);
    expect(host.textContent).toContain('600 pcs');
    expect(host.textContent).toContain('35% · 600 pcs');
    expect(HAS_ZH.test(host.textContent || ''), host.textContent || '').toBe(false);

    // Switch to fabric tab
    await act(async () => {
      getByRole(host, 'tab', { name: /Fabric/ }).click();
    });
    const fabricHeaders = [...host.querySelectorAll('.mist-kb-h')].map((el) => el.textContent?.replace(/\d+$/, '').trim());
    expect(fabricHeaders).toEqual(['Greige fabric', 'Dyeing & finishing', 'Finishing', 'Final inspection', 'Completed']);
    expect(host.textContent).toContain('1,200 m');
    expect(host.textContent).toContain('50% · 1,200 m');
    expect(HAS_ZH.test(host.textContent || ''), host.textContent || '').toBe(false);

    // 2. PricingParamsPanel empty & validation states
    await act(async () => {
      root!.render(
        <MistRoot>
          <ToastProvider>
            <Nav.Provider
              value={{
                route: { view: 'pricing' },
                go,
                theme: 'light',
                toggleTheme: vi.fn(),
                openPalette: vi.fn(),
                openAI: vi.fn(),
              }}
            >
              <PricingParamsPanel />
            </Nav.Provider>
          </ToastProvider>
        </MistRoot>,
      );
    });

    expect(host.querySelector('[data-params-reason]')?.textContent).toBe(
      'Standard markup rate must be a number between 0 and 200 with up to 2 decimal places',
    );
    expect(host.textContent).toContain('No standard parameters set yet');
    expect(host.textContent).toContain('Garment · Currently applicable');
    expect(host.textContent).toContain('Fabric · Currently applicable');
    expect(HAS_ZH.test(host.textContent || ''), host.textContent || '').toBe(false);

    // Fill markup rate, leave reason empty -> switches to reason validation prompt in English
    fillByLabel(host, 'Standard Cost Markup Rate', '20');
    expect(host.querySelector('[data-params-reason]')?.textContent).toBe('Enter a reason for the change');

    // Fill reason -> switches to ready hint in English
    fillByLabel(host, 'Reason for Parameter Adjustment', 'Annual review');
    expect(HAS_ZH.test(host.querySelector('[data-params-reason]')?.textContent || '')).toBe(false);

    // Populated versions + upcoming version -> 100% English with zero CJK and zero fullwidth punctuation
    bridge.allPermissions = true;
    bridge.w.state.platform.pricingParams = [
      {
        id: 'pp-1',
        family: 'garment',
        version: 1,
        profitMargin: '20',
        commissionRate: '5',
        effectiveFrom: '2026-01-01',
        reason: 'Baseline policy',
        createdAt: '2026-01-01T00:00:00.000Z',
        createdBy: 'Alex Lin',
        createdById: 'sales',
      },
      {
        id: 'pp-2',
        family: 'garment',
        version: 2,
        profitMargin: '22',
        commissionRate: '3',
        effectiveFrom: '2099-01-01',
        reason: 'Next season update',
        createdAt: '2026-06-01T00:00:00.000Z',
        createdBy: 'Alex Lin',
        createdById: 'sales',
      },
    ];
    await act(async () => {
      root!.render(
        <MistRoot>
          <ToastProvider>
            <Nav.Provider
              value={{
                route: { view: 'pricing' },
                go,
                theme: 'light',
                toggleTheme: vi.fn(),
                openPalette: vi.fn(),
                openAI: vi.fn(),
              }}
            >
              <PricingParamsPanel />
            </Nav.Provider>
          </ToastProvider>
        </MistRoot>,
      );
    });
    expect(host.textContent).toContain('Markup 20% · Commission 5%');
    expect(host.textContent).toContain('Upcoming: V2 · Markup 22% · Commission 3% (from 2099-01-01)');
    expect(HAS_ZH.test(host.textContent || ''), host.textContent || '').toBe(false);
    expect(/[（）]/.test(host.textContent || ''), host.textContent || '').toBe(false);

    // Non-admin user -> readonly message in English
    bridge.allPermissions = false;
    bridge.permissions = new Set();
    await act(async () => {
      root!.render(
        <MistRoot>
          <ToastProvider>
            <Nav.Provider
              value={{
                route: { view: 'pricing' },
                go,
                theme: 'light',
                toggleTheme: vi.fn(),
                openPalette: vi.fn(),
                openAI: vi.fn(),
              }}
            >
              <PricingParamsPanel />
            </Nav.Provider>
          </ToastProvider>
        </MistRoot>,
      );
    });
    expect(host.querySelector('[data-params-reason]')?.textContent).toBe(
      'Only management with pricing administration access can modify standard parameters',
    );
    expect(HAS_ZH.test(host.textContent || ''), host.textContent || '').toBe(false);
  });
});
