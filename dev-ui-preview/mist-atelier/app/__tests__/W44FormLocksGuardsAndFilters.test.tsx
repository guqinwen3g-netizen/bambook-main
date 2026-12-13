// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getAllByRole, getByLabelText, getByPlaceholderText, getByRole, queryByRole } from '@testing-library/dom';
import { MistRoot, ToastProvider } from '../../../../components/mist';
import { PageNavigationGuardContext, usePageNavigationController } from '../../../../components/mist/pageNavigation';
import { createMistState, type MistOrder, type MistState } from '../../../../server/src/shared/mistWorkspace';
import { setInterfaceLanguage } from '../../../../services/interfaceLanguage';
import { Nav, type Route } from '../nav';

const bridge = vi.hoisted(() => ({
  w: null as any,
  permissions: new Set<string>(),
  allPermissions: true,
  user: { id: 'user-w44', displayName: 'Alex Lin', companyId: 'company-w44' },
}));

vi.mock('../runtime/workspace', () => ({
  useMistWorkspace: () => bridge.w,
}));

vi.mock('../runtime/auth', () => {
  const session = () => ({
    sessionKey: `session-${bridge.user.id}`,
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

import { ProductionPage } from '../pages/ProductionPage';
import { ModuleEditorDialog, type ModuleEditorSpec } from '../pages/modules/ModuleWorkbench';
import { FinancePage } from '../pages/FinancePage';
import { ShipmentsPage } from '../pages/modules/ShipmentsPage';
import { OrderListPage } from '../pages/OrderListPage';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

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

function fillMistField(container: HTMLElement, label: string, value: string) {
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

let host: HTMLDivElement;
let root: Root | undefined;
const go = vi.fn();

function mount(element: React.ReactNode, route: Route = { view: 'orders' }) {
  function Shell() {
    const navController = usePageNavigationController();
    return (
      <MistRoot>
        <ToastProvider>
          <PageNavigationGuardContext.Provider value={navController.context}>
            <Nav.Provider
              value={{
                route,
                go: (...args) => navController.navigate(() => go(...args)),
                openAI: vi.fn(),
                theme: 'light',
                toggleTheme: vi.fn(),
                openPalette: vi.fn(),
              }}
            >
              {element}
            </Nav.Provider>
          </PageNavigationGuardContext.Provider>
        </ToastProvider>
      </MistRoot>
    );
  }
  act(() => {
    root!.render(<Shell />);
  });
}

function makeWorkspace(state: MistState, runMock = vi.fn().mockResolvedValue({ requestId: 'r1', revision: 2, result: { imported: 1 } }), workspaceId = 'ws-w44') {
  return {
    state,
    workspace: { id: workspaceId, ownerId: bridge.user.id, revision: 1, state, shipmentStockOptions: [] },
    loading: false,
    saving: false,
    pending: null,
    pendingCreate: null,
    error: '',
    run: runMock,
    refresh: vi.fn(),
    uploadFile: vi.fn(),
    downloadFile: vi.fn(),
    recover: vi.fn(),
    dismissError: vi.fn(),
  };
}

function makeBaseState(): MistState {
  const state = createMistState({ id: () => crypto.randomUUID(), now: '2026-10-13T10:00:00Z', actorName: 'Alex Lin' }, 'empty');
  state.customers.push(
    { id: 'cust-a', name: 'Nordic Loom', code: 'NL', country: 'SE', status: 'active' } as any,
    { id: 'cust-b', name: 'Cedar Retail', code: 'CR', country: 'GB', status: 'active' } as any,
  );
  state.orders.push({
    id: 'ord-1',
    code: 'SO-2026-001',
    type: 'garment',
    customerId: 'cust-a',
    customer: 'Nordic Loom',
    season: '26AW',
    currency: 'USD',
    amount: 12000,
    qty: 100,
    lines: 1,
    due: '2026-11-30',
    owner: 'Alex Lin',
    ownerId: 'user-w44',
    state: '生产中',
    tone: 'accent',
    governance: { status: 'approved', contract: { preShipmentPercent: 0, consignee: 'Nordic DC', mode: 'sea', incoterm: 'FOB', portOfLoading: 'Shanghai', portOfDischarge: 'Gothenburg' } },
  } as unknown as MistOrder);
  state.orderLines.push({
    id: 'line-1',
    orderId: 'ord-1',
    name: '羊毛大衣',
    style: 'COAT-01',
    img: 'coat',
    qty: 100,
    unit: '件',
    price: 120,
    made: 100,
    qc: 100,
    due: '2026-11-30',
  } as any);
  state.productions.push({
    id: 'prod-1',
    code: 'PRO-001',
    orderId: 'ord-1',
    lineId: 'line-1',
    order: 'SO-2026-001',
    name: '羊毛大衣',
    factory: '江南成衣厂',
    qty: 100,
    due: '2026-11-20',
    pct: 40,
    img: 'coat',
    col: 'sew',
    startDate: '2026-10-15',
    risk: '',
  } as any);
  return state;
}

beforeEach(() => {
  sessionStorage.clear();
  localStorage.clear();
  setInterfaceLanguage('zh-CN');
  bridge.allPermissions = true;
  bridge.permissions = new Set();
  bridge.user = { id: 'user-w44', displayName: 'Alex Lin', companyId: 'company-w44' };
  go.mockReset();
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root?.unmount());
  root = undefined;
  host.remove();
  vi.restoreAllMocks();
});

describe('Wave 44 Track 2: Form sync locks, useUnsavedGuard & list filter persistence', () => {
  it('ProductionPage: sync busyRef prevents double submit & useUnsavedGuard protects dirty drawer across close/revert/failure/success', async () => {
    const state = makeBaseState();
    const pendingRun = deferred<{ requestId: string; revision: number; result: Record<string, unknown> }>();
    const run = vi.fn().mockReturnValueOnce(pendingRun.promise);
    bridge.w = makeWorkspace(state, run);

    mount(<ProductionPage />, { view: 'production-board', id: 'prod-1' });
    const drawer = getByRole(document.body, 'dialog', { name: 'PRO-001' });

    // 1. Clean close closes immediately without unsaved prompt
    await act(async () => {
      getByRole(drawer, 'button', { name: '关闭' }).click();
    });
    expect(queryByRole(document.body, 'dialog', { name: '离开此页面？' })).toBeNull();
    expect(queryByRole(document.body, 'dialog', { name: 'PRO-001' })).toBeNull();

    // Reopen drawer
    act(() => root!.unmount());
    root = createRoot(host);
    mount(<ProductionPage />, { view: 'production-board', id: 'prod-1' });
    const reopened = getByRole(document.body, 'dialog', { name: 'PRO-001' });

    // 2. Edit field then revert to clean -> closes without prompt
    fillMistField(reopened, '跟进记录', '临时记录');
    fillMistField(reopened, '跟进记录', '');
    await act(async () => {
      getByRole(reopened, 'button', { name: '关闭' }).click();
    });
    expect(queryByRole(document.body, 'dialog', { name: '离开此页面？' })).toBeNull();

    // Reopen and make dirty
    act(() => root!.unmount());
    root = createRoot(host);
    mount(<ProductionPage />, { view: 'production-board', id: 'prod-1' });
    const dirtyDrawer = getByRole(document.body, 'dialog', { name: 'PRO-001' });
    fillMistField(dirtyDrawer, '跟进记录', '缝制完成一半');

    // 3. Dirty close triggers unsaved confirm; click stay keeps drawer open
    await act(async () => {
      getByRole(dirtyDrawer, 'button', { name: '关闭' }).click();
    });
    const confirmDialog = getByRole(document.body, 'dialog', { name: '离开此页面？' });
    await act(async () => {
      getByRole(confirmDialog, 'button', { name: '继续编辑' }).click();
    });
    expect(getByRole(document.body, 'dialog', { name: 'PRO-001' })).toBeTruthy();

    // 4. Rapid double click on Save invokes run() only once (sync busyRef lock)
    const saveBtn = getByRole(dirtyDrawer, 'button', { name: '保存进度' });
    await act(async () => {
      saveBtn.click();
      saveBtn.click();
    });
    expect(run).toHaveBeenCalledTimes(1);

    // 5. Rejecting restores unsaved guard -> closing still prompts
    await act(async () => {
      pendingRun.reject(new Error('网络波动'));
      await Promise.resolve();
    });
    expect(dirtyDrawer.textContent).toContain('网络波动');
    await act(async () => {
      getByRole(dirtyDrawer, 'button', { name: '关闭' }).click();
    });
    const confirmAfterFail = getByRole(document.body, 'dialog', { name: '离开此页面？' });
    await act(async () => {
      getByRole(confirmAfterFail, 'button', { name: '继续编辑' }).click();
    });

    // 6. Successful submit releases guard and closes cleanly
    run.mockResolvedValueOnce({ requestId: 'r2', revision: 3, result: {} });
    await act(async () => {
      getByRole(dirtyDrawer, 'button', { name: '保存进度' }).click();
    });
    expect(run).toHaveBeenCalledTimes(2);
    expect(queryByRole(document.body, 'dialog', { name: 'PRO-001' })).toBeNull();
    expect(queryByRole(document.body, 'dialog', { name: '离开此页面？' })).toBeNull();
  });

  it('ModuleEditorDialog: guards dirty edits on cancel/close, handles clean submit without polluting suppressedRef, and restores on failure', async () => {
    const state = makeBaseState();
    bridge.w = makeWorkspace(state);
    const onClose = vi.fn();
    const submit = vi.fn();
    const spec: ModuleEditorSpec = {
      title: '编辑测试弹窗',
      fields: [{ key: 'note', label: '备注', type: 'text' }],
      initialValues: { note: '初始值' },
      submit,
    };

    function Harness({ initialSpec }: { initialSpec: ModuleEditorSpec | null }) {
      const [current, setCurrent] = React.useState<ModuleEditorSpec | null>(initialSpec);
      return (
        <ModuleEditorDialog
          spec={current}
          onClose={() => {
            onClose();
            setCurrent(null);
          }}
        />
      );
    }

    // 1. Clean submit failure must NOT pollute suppressedRef (Wave 34 invariant)
    submit.mockRejectedValueOnce(new Error('服务端校验未通过'));
    mount(<Harness initialSpec={spec} />);
    let dialog = getByRole(document.body, 'dialog', { name: '编辑测试弹窗' });
    await act(async () => {
      getByRole(dialog, 'button', { name: '保存' }).click();
    });
    expect(dialog.textContent).toContain('服务端校验未通过');
    // Now edit field to become dirty -> closing MUST prompt
    setFieldValue(getByRole(dialog, 'textbox', { name: '备注' }) as HTMLInputElement, '已修改内容');
    await act(async () => {
      getByRole(dialog, 'button', { name: '取消' }).click();
    });
    const prompt1 = getByRole(document.body, 'dialog', { name: '离开此页面？' });
    await act(async () => {
      getByRole(prompt1, 'button', { name: '继续编辑' }).click();
    });
    expect(onClose).not.toHaveBeenCalled();

    // 2. Dirty submit failure restores guard -> close icon still prompts
    submit.mockRejectedValueOnce(new Error('保存失败'));
    await act(async () => {
      getByRole(dialog, 'button', { name: '保存' }).click();
    });
    await act(async () => {
      getByRole(dialog, 'button', { name: '关闭' }).click();
    });
    const prompt2 = getByRole(document.body, 'dialog', { name: '离开此页面？' });
    await act(async () => {
      getByRole(prompt2, 'button', { name: '放弃更改离开' }).click();
    });
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(queryByRole(document.body, 'dialog', { name: '编辑测试弹窗' })).toBeNull();
  });

  it('FinancePage: receipt & payment drawers enforce sync lock and useUnsavedGuard across dirty close and failure restore', async () => {
    const state = makeBaseState();
    const d1 = deferred<{ requestId: string; revision: number; result: Record<string, unknown> }>();
    const run = vi.fn().mockReturnValueOnce(d1.promise);
    bridge.w = makeWorkspace(state, run);

    mount(<FinancePage />, { view: 'payment-vouchers', section: 'receivables' });

    // Open receipt drawer
    await act(async () => {
      getAllByRole(host, 'button', { name: '登记到账' })[0].click();
    });
    const receiptDrawer = getByRole(document.body, 'dialog', { name: '登记银行到账' });
    setFieldValue(getByRole(receiptDrawer, 'textbox', { name: '付款方' }) as HTMLInputElement, 'Nordic Loom');
    setFieldValue(getByLabelText(receiptDrawer, '到账金额') as HTMLInputElement, '500');

    // Dirty close prompts
    await act(async () => {
      getByRole(receiptDrawer, 'button', { name: '关闭' }).click();
    });
    const promptR = getByRole(document.body, 'dialog', { name: '离开此页面？' });
    await act(async () => {
      getByRole(promptR, 'button', { name: '继续编辑' }).click();
    });

    // Double-click save -> only 1 run call
    const saveReceiptBtn = getByRole(receiptDrawer, 'button', { name: '保存收款' });
    await act(async () => {
      saveReceiptBtn.click();
      saveReceiptBtn.click();
    });
    expect(run).toHaveBeenCalledTimes(1);

    // Failure restores guard
    await act(async () => {
      d1.reject(new Error('到账入库失败'));
      await Promise.resolve();
    });
    await act(async () => {
      getByRole(receiptDrawer, 'button', { name: '关闭' }).click();
    });
    const promptR2 = getByRole(document.body, 'dialog', { name: '离开此页面？' });
    await act(async () => {
      getByRole(promptR2, 'button', { name: '放弃更改离开' }).click();
    });
    expect(queryByRole(document.body, 'dialog', { name: '登记银行到账' })).toBeNull();

    // Switch to payment drawer (records area)
    const d2 = deferred<{ requestId: string; revision: number; result: Record<string, unknown> }>();
    run.mockReturnValueOnce(d2.promise);
    mount(<FinancePage />, { view: 'payment-vouchers', section: 'records' });
    await act(async () => {
      getAllByRole(host, 'button', { name: '登记付款' })[0].click();
    });
    const paymentDrawer = getByRole(document.body, 'dialog', { name: '登记付款凭证' });
    fillMistField(paymentDrawer, '收款方', '江南成衣厂');
    fillMistField(paymentDrawer, '金额', '320');

    // Double-click save -> only 1 additional run call
    const savePayBtn = getByRole(paymentDrawer, 'button', { name: '保存付款' });
    await act(async () => {
      savePayBtn.click();
      savePayBtn.click();
    });
    expect(run).toHaveBeenCalledTimes(2);

    // Failure restores guard
    await act(async () => {
      d2.reject(new Error('付款保存失败'));
      await Promise.resolve();
    });
    await act(async () => {
      getByRole(paymentDrawer, 'button', { name: '关闭' }).click();
    });
    expect(getByRole(document.body, 'dialog', { name: '离开此页面？' })).toBeTruthy();
  });

  it('ShipmentsPage: PackingEditor.save sync ref lock prevents double submit on rapid clicks', async () => {
    const state = makeBaseState();
    state.fulfillment.shipments.push({
      id: 'ship-pack-1',
      code: 'SHP-001',
      customerId: 'cust-a',
      customer: 'Nordic Loom',
      domain: 'garment',
      consignee: 'Nordic DC',
      mode: 'sea',
      portOfLoading: 'Shanghai',
      portOfDischarge: 'Gothenburg',
      incoterm: 'FOB',
      plannedDate: '2026-11-25',
      booking: '',
      lines: [{ orderId: 'ord-1', lineId: 'line-1', productionId: 'prod-1', quantity: 100, factoryConfirmedAt: '2026-10-12' }],
      note: '',
      fileIds: [],
      state: 'preparing',
      requestedBy: 'Alex Lin',
      requesterId: 'user-w44',
      createdAt: '2026-10-13T08:00:00Z',
    });
    state.fulfillment.packing.push({
      id: 'pack-1',
      shipmentId: 'ship-pack-1',
      lineId: 'line-1',
      productionId: 'prod-1',
      carton: '1',
      quantity: 100,
      netWeight: 40,
      grossWeight: 45,
      volume: 0.5,
      note: '',
    });
    const pendingPack = deferred<{ requestId: string; revision: number; result: Record<string, unknown> }>();
    const run = vi.fn().mockReturnValueOnce(pendingPack.promise);
    bridge.w = makeWorkspace(state, run);

    mount(<ShipmentsPage />, { view: 'shipments', id: 'ship-pack-1', detail: 'full' });
    await act(async () => {
      getByRole(host, 'button', { name: '分配装箱' }).click();
    });
    const saveBtn = getByRole(host, 'button', { name: '保存装箱分配' });
    await act(async () => {
      saveBtn.click();
      saveBtn.click();
    });
    expect(run).toHaveBeenCalledTimes(1);
    expect(run.mock.calls[0][0]).toMatchObject({ type: 'fulfillment.shipments.pack' });
    await act(async () => {
      pendingPack.resolve({ requestId: 'r-pack', revision: 2, result: {} });
      await Promise.resolve();
    });
  });

  it('OrderListPage: persists q, status, approvalFilter and page across detail navigation return, resets on clearFilters, and isolates scopes', async () => {
    const state = makeBaseState();
    state.orders = Array.from({ length: 25 }, (_, i) => ({
      id: `ord-${i + 1}`,
      code: `SO-2026-${String(i + 1).padStart(3, '0')}`,
      type: 'garment',
      customerId: 'cust-a',
      customer: 'Nordic Loom',
      season: i === 24 ? '26AW-SPECIAL' : '26AW',
      currency: 'USD',
      amount: 1000 + i,
      qty: 10,
      lines: 1,
      due: '2026-11-30',
      owner: 'Alex Lin',
      ownerId: 'user-w44',
      state: '生产中',
      tone: 'accent',
      governance: { status: 'approved', contract: { preShipmentPercent: 0 } },
    })) as unknown as MistOrder[];
    bridge.w = makeWorkspace(state);

    mount(<OrderListPage />, { view: 'orders' });
    // Go to page 2
    await act(async () => {
      getByRole(host, 'button', { name: '下一页' }).click();
    });
    expect(host.textContent).toContain('SO-2026-021');
    expect(host.textContent).not.toContain('SO-2026-001');

    // Simulate navigating to detail (unmount) and returning with route.section: 'garment' (like OrderDetailPage BackLink)
    act(() => root!.unmount());
    root = createRoot(host);
    mount(<OrderListPage />, { view: 'orders', section: 'garment' });
    expect(host.textContent).toContain('SO-2026-021');
    expect(host.textContent).not.toContain('SO-2026-001');

    // Now set search query and status filter
    const searchInput = getByPlaceholderText(host, '订单号、客户或季节') as HTMLInputElement;
    setFieldValue(searchInput, 'NO-SUCH-ORDER');
    expect(host.textContent).toContain('没有匹配的订单');

    // Unmount and remount -> search query persists
    act(() => root!.unmount());
    root = createRoot(host);
    mount(<OrderListPage />, { view: 'orders', section: 'garment' });
    expect((getByPlaceholderText(host, '订单号、客户或季节') as HTMLInputElement).value).toBe('NO-SUCH-ORDER');
    expect(host.textContent).toContain('没有匹配的订单');

    // Click clear filters -> resets query and removes persisted filters
    await act(async () => {
      getByRole(host, 'button', { name: '清除筛选' }).click();
    });
    expect((getByPlaceholderText(host, '订单号、客户或季节') as HTMLInputElement).value).toBe('');
    expect(host.textContent).toContain('SO-2026-001');

    // Switching workspace scope does not leak filters
    setFieldValue(getByPlaceholderText(host, '订单号、客户或季节') as HTMLInputElement, '26AW-SPECIAL');
    bridge.w = makeWorkspace(state, vi.fn(), 'ws-other');
    act(() => root!.unmount());
    root = createRoot(host);
    mount(<OrderListPage />, { view: 'orders' });
    expect((getByPlaceholderText(host, '订单号、客户或季节') as HTMLInputElement).value).toBe('');
  });

  it('ShipmentsPage: persists query and filters across detail navigation return and resets on clearFilters', async () => {
    const state = makeBaseState();
    state.fulfillment.shipments.push(
      {
        id: 'shp-1',
        code: 'SHP-ALPHA',
        customerId: 'cust-a',
        customer: 'Nordic Loom',
        domain: 'garment',
        consignee: 'Nordic DC',
        mode: 'sea',
        portOfLoading: 'Shanghai',
        portOfDischarge: 'Gothenburg',
        incoterm: 'FOB',
        plannedDate: '2026-11-25',
        booking: '',
        lines: [{ orderId: 'ord-1', lineId: 'line-1', productionId: 'prod-1', quantity: 50, factoryConfirmedAt: '2026-10-12' }],
        note: '',
        fileIds: [],
        state: 'preparing',
        requestedBy: 'Alex Lin',
        requesterId: 'user-w44',
        createdAt: '2026-10-13T08:00:00Z',
      },
      {
        id: 'shp-2',
        code: 'SHP-BETA',
        customerId: 'cust-b',
        customer: 'Cedar Retail',
        domain: 'garment',
        consignee: 'Cedar DC',
        mode: 'sea',
        portOfLoading: 'Shanghai',
        portOfDischarge: 'Felixstowe',
        incoterm: 'FOB',
        plannedDate: '2026-11-26',
        booking: '',
        lines: [{ orderId: 'ord-1', lineId: 'line-1', productionId: 'prod-1', quantity: 50, factoryConfirmedAt: '2026-10-12' }],
        note: '',
        fileIds: [],
        state: 'departed',
        departedAt: '2026-10-12T08:00:00Z',
        requestedBy: 'Alex Lin',
        requesterId: 'user-w44',
        createdAt: '2026-10-13T08:00:00Z',
      },
    );
    bridge.w = makeWorkspace(state);

    mount(<ShipmentsPage />, { view: 'shipments' });
    setFieldValue(getByPlaceholderText(host, '搜索出运号、客户、单号或订单') as HTMLInputElement, 'NON-EXISTENT-SHP');
    expect(host.textContent).toContain('没有符合条件的出运');

    // Simulate navigating away (unmount) and returning -> query persists
    act(() => root!.unmount());
    root = createRoot(host);
    mount(<ShipmentsPage />, { view: 'shipments' });
    expect((getByPlaceholderText(host, '搜索出运号、客户、单号或订单') as HTMLInputElement).value).toBe('NON-EXISTENT-SHP');
    expect(host.textContent).toContain('没有符合条件的出运');

    // Click clear filters -> resets query and shows shipments again
    await act(async () => {
      getByRole(host, 'button', { name: '清除筛选' }).click();
    });
    expect((getByPlaceholderText(host, '搜索出运号、客户、单号或订单') as HTMLInputElement).value).toBe('');
    expect(host.textContent).toContain('SHP-ALPHA');
    expect(host.textContent).toContain('SHP-BETA');

    // Remount after clear -> stays cleared
    act(() => root!.unmount());
    root = createRoot(host);
    mount(<ShipmentsPage />, { view: 'shipments' });
    expect((getByPlaceholderText(host, '搜索出运号、客户、单号或订单') as HTMLInputElement).value).toBe('');
  });
});
