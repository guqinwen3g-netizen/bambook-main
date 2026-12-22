// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getAllByRole, getByRole, queryByRole } from '@testing-library/dom';
import { MistRoot, ToastProvider } from '../../../../../components/mist';
import { PageNavigationGuardContext, usePageNavigationController } from '../../../../../components/mist/pageNavigation';
import { createMistState, type MistState } from '../../../../../server/src/shared/mistWorkspace';
import type { FulfillmentShippingPlan } from '../../../../../server/src/shared/mistShippingPlan';
import { ensureEnglishCatalogue, setInterfaceLanguage } from '../../../../../services/interfaceLanguage';

const store = vi.hoisted(() => ({
  state: null as MistState | null,
  workspace: { id: 'w', revision: 0 },
  loading: false,
  error: '',
  saving: false,
  pending: null,
  run: vi.fn(),
  refresh: vi.fn(),
}));
vi.mock('../../runtime/workspace', () => ({ useMistWorkspace: () => store }));

import { ShippingPlansPanel, hasMoreThan4Decimals } from './ShippingPlansPanel';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLElement;
let root: Root;
let attemptNav: (proceed: () => void) => void = proceed => proceed();
const onConvertToShipment = vi.fn();
const onOpenShipment = vi.fn();
const onOpenOrder = vi.fn();

function GuardHost({ children }: { children: React.ReactNode }) {
  const controller = usePageNavigationController();
  attemptNav = controller.attempt;
  return (
    <PageNavigationGuardContext.Provider value={controller.register}>
      {children}
    </PageNavigationGuardContext.Provider>
  );
}

function renderPanel(props: Partial<React.ComponentProps<typeof ShippingPlansPanel>> = {}) {
  act(() =>
    root.render(
      <MistRoot>
        <ToastProvider>
          <GuardHost>
            <ShippingPlansPanel
              domain="garment"
              business={true}
              onConvertToShipment={onConvertToShipment}
              onOpenShipment={onOpenShipment}
              onOpenOrder={onOpenOrder}
              {...props}
            />
          </GuardHost>
        </ToastProvider>
      </MistRoot>,
    ),
  );
}

async function click(node: HTMLElement) {
  await act(async () => node.click());
}

function typeInto(input: HTMLInputElement | HTMLTextAreaElement, value: string) {
  act(() => {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input), 'value')!.set!.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

function seedState(): MistState {
  const s = createMistState(
    { id: () => crypto.randomUUID(), now: '2026-12-10T10:00:00Z', actorName: '经办人' },
    'empty',
  );
  s.customers.push({ id: 'c1', name: 'Cedar' } as any, { id: 'c2', name: 'Nordic' } as any);
  s.orders.push(
    {
      id: 'o1',
      code: 'SO-1',
      type: 'garment',
      customerId: 'c1',
      customer: 'Cedar',
      currency: 'USD',
      amount: 1000,
      state: '生产中',
      governance: {
        status: 'approved',
        contract: { kind: 'external', poNumber: 'PO-101', incoterm: 'FOB 上海', preShipmentPercent: 0 },
      },
    } as any,
    {
      id: 'o2',
      code: 'SO-2',
      type: 'garment',
      customerId: 'c1',
      customer: 'Cedar',
      currency: 'USD',
      amount: 2000,
      state: '生产中',
      governance: {
        status: 'approved',
        contract: { kind: 'external', poNumber: 'PO-102', incoterm: 'FOB 上海', preShipmentPercent: 0 },
      },
    } as any,
  );
  s.orderLines.push(
    {
      id: 'l1',
      orderId: 'o1',
      name: '大衣',
      style: 'COAT-1',
      img: '',
      qty: 100,
      unit: '件',
      price: 10,
      made: 100,
      qc: 100,
      due: '2027-01-10',
    } as any,
    {
      id: 'l2',
      orderId: 'o2',
      name: '风衣',
      style: 'TRENCH-1',
      img: '',
      qty: 80,
      unit: '件',
      price: 25,
      made: 0,
      qc: 0,
      due: '2027-01-20',
      note: '二批配色',
    } as any,
  );
  s.productions.push(
    {
      id: 'p1',
      code: 'PR-1',
      orderId: 'o1',
      lineId: 'l1',
      order: 'SO-1',
      name: '大衣',
      factory: '华泰成衣厂',
      qty: 100,
      due: '2027-01-05',
      pct: 100,
      img: '',
      col: 'done',
    },
    {
      id: 'p2',
      code: 'PR-2',
      orderId: 'o2',
      lineId: 'l2',
      order: 'SO-2',
      name: '风衣',
      factory: '宏远成衣厂',
      qty: 80,
      due: '2027-01-15',
      pct: 20,
      img: '',
      col: 'cut',
    },
  );
  s.fulfillment.productionFacts.push({
    productionId: 'p1',
    sizes: [],
    completion: {
      quantity: 100,
      date: '2026-12-08',
      evidence: '已完工',
      actor: '后勤',
      at: '2026-12-08T08:00:00Z',
      fileIds: [],
    },
  } as any);
  const plans: FulfillmentShippingPlan[] = [
    {
      id: 'spl-1',
      code: 'SPL-2612-001',
      customerId: 'c1',
      customer: 'Cedar',
      domain: 'garment',
      targetDate: '2027-01-15',
      consignee: 'PT. DAESE',
      portOfDischarge: 'Jakarta',
      mode: 'sea',
      lines: [
        { orderId: 'o1', lineId: 'l1', productionId: 'p1', quantity: 40 },
        { orderId: 'o2', lineId: 'l2', productionId: 'p2', quantity: 20 },
      ],
      note: '首票排期',
      state: 'planned',
      ownerId: 'biz',
      ownerName: '经办人',
      createdAt: '2026-12-09T00:00:00Z',
      updatedAt: '2026-12-09T00:00:00Z',
    },
  ];
  (s.fulfillment as any).shippingPlans = plans;
  return s;
}

beforeEach(() => {
  store.state = seedState();
  store.loading = false;
  store.saving = false;
  store.pending = null;
  store.error = '';
  store.run.mockReset();
  store.run.mockResolvedValue({ result: {} });
  onConvertToShipment.mockReset();
  onOpenShipment.mockReset();
  onOpenOrder.mockReset();
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

describe('ShippingPlansPanel pre-indexing and ShippingPlanEditorDialog useUnsavedGuard', () => {
  it('closes ShippingPlanEditorDialog immediately when clean or reverted to initial snapshot without false-positive guard', async () => {
    renderPanel();

    // 1. Clean new dialog closes immediately on 取消
    await click(getByRole(host, 'button', { name: '新建出运计划', exact: true }));
    let editor = getByRole(document.body, 'dialog', { name: '新建出运计划' });
    await click(getByRole(editor, 'button', { name: '取消', exact: true }));
    expect(queryByRole(document.body, 'dialog', { name: '离开此页面？' })).toBeNull();
    expect(queryByRole(document.body, 'dialog', { name: '新建出运计划' })).toBeNull();

    // 2. Clean edit dialog closes immediately on scrim click and Escape
    const planTable = getByRole(host, 'table', { name: '出运计划列表' });
    await click(getByRole(planTable, 'button', { name: '编辑', exact: true }));
    editor = getByRole(document.body, 'dialog', { name: '编辑出运计划 SPL-2612-001' });
    const scrim = document.body.querySelector('.mist-scrim') as HTMLElement;
    await click(scrim);
    expect(queryByRole(document.body, 'dialog', { name: '离开此页面？' })).toBeNull();
    expect(queryByRole(document.body, 'dialog', { name: '编辑出运计划 SPL-2612-001' })).toBeNull();

    // 3. Edit field then revert to initial value -> clean again -> closes on Escape without guard
    await click(getByRole(planTable, 'button', { name: '编辑', exact: true }));
    editor = getByRole(document.body, 'dialog', { name: '编辑出运计划 SPL-2612-001' });
    const consigneeInput = getByRole(editor, 'textbox', { name: '拟发收货方 / 指定成衣厂' }) as HTMLInputElement;
    typeInto(consigneeInput, 'TEMP RECEIVER');
    typeInto(consigneeInput, 'PT. DAESE');
    // Also add a row and remove it back -> still clean
    await click(getByRole(editor, 'button', { name: '增加条目', exact: true }));
    const removeButtons = getAllByRole(editor, 'button', { name: /^移除第 \d+ 条$/ });
    expect(removeButtons.map(btn => btn.getAttribute('aria-label'))).toEqual(['移除第 1 条', '移除第 2 条', '移除第 3 条']);
    await click(removeButtons[removeButtons.length - 1]);

    act(() => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    expect(queryByRole(document.body, 'dialog', { name: '离开此页面？' })).toBeNull();
    expect(queryByRole(document.body, 'dialog', { name: '编辑出运计划 SPL-2612-001' })).toBeNull();
  });

  it('intercepts cancel, scrim, Escape, in-app navigation, and beforeunload when dirty, restores on failed save, and releases on successful save', async () => {
    renderPanel();
    const planTable = getByRole(host, 'table', { name: '出运计划列表' });
    await click(getByRole(planTable, 'button', { name: '编辑', exact: true }));
    const editor = getByRole(document.body, 'dialog', { name: '编辑出运计划 SPL-2612-001' });

    // Edit line quantity to make dialog dirty
    const qtyInput = getByRole(editor, 'spinbutton', { name: '计划数量 1' }) as HTMLInputElement;
    typeInto(qtyInput, '55');

    // 1. Cancel button intercepts and preserves draft on 继续编辑
    await click(getByRole(editor, 'button', { name: '取消', exact: true }));
    expect(getByRole(document.body, 'dialog', { name: '离开此页面？' })).toBeTruthy();
    await click(getByRole(document.body, 'button', { name: '继续编辑', exact: true }));
    expect(queryByRole(document.body, 'dialog', { name: '离开此页面？' })).toBeNull();
    expect((getByRole(editor, 'spinbutton', { name: '计划数量 1' }) as HTMLInputElement).value).toBe('55');

    // 2. Scrim click intercepts
    const scrims = document.body.querySelectorAll<HTMLElement>('.mist-scrim');
    await click(scrims[0]);
    expect(getByRole(document.body, 'dialog', { name: '离开此页面？' })).toBeTruthy();
    await click(getByRole(document.body, 'button', { name: '继续编辑', exact: true }));

    // 3. Escape key intercepts; second Escape dismisses only confirm dialog
    act(() => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    expect(getByRole(document.body, 'dialog', { name: '离开此页面？' })).toBeTruthy();
    act(() => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    expect(queryByRole(document.body, 'dialog', { name: '离开此页面？' })).toBeNull();
    expect(getByRole(document.body, 'dialog', { name: '编辑出运计划 SPL-2612-001' })).toBeTruthy();

    // 4. In-app navigation intercepts
    const navProceed = vi.fn();
    act(() => attemptNav(navProceed));
    expect(navProceed).not.toHaveBeenCalled();
    expect(getByRole(document.body, 'dialog', { name: '离开此页面？' })).toBeTruthy();
    await click(getByRole(document.body, 'button', { name: '继续编辑', exact: true }));

    // 5. Browser refresh (beforeunload) is prevented while dirty
    const beforeUnload = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(beforeUnload);
    expect(beforeUnload.defaultPrevented).toBe(true);

    // 6. Failed save calls restore() so guard stays active afterward
    store.run.mockRejectedValueOnce(new Error('排期保存冲突'));
    await click(getByRole(editor, 'button', { name: '保存修改', exact: true }));
    expect(editor.textContent).toContain('排期保存冲突');
    await click(getByRole(editor, 'button', { name: '取消', exact: true }));
    expect(getByRole(document.body, 'dialog', { name: '离开此页面？' })).toBeTruthy();
    await click(getByRole(document.body, 'button', { name: '继续编辑', exact: true }));

    // 7. Successful save calls release() and closes cleanly without confirmation dialog
    store.run.mockResolvedValueOnce({ result: {} });
    await click(getByRole(editor, 'button', { name: '保存修改', exact: true }));
    expect(queryByRole(document.body, 'dialog', { name: '离开此页面？' })).toBeNull();
    expect(queryByRole(document.body, 'dialog', { name: '编辑出运计划 SPL-2612-001' })).toBeNull();
    expect(store.run).toHaveBeenLastCalledWith(
      expect.objectContaining({
        type: 'fulfillment.shippingPlans.save',
        payload: expect.objectContaining({
          id: 'spl-1',
          lines: expect.arrayContaining([expect.objectContaining({ lineId: 'l1', quantity: 55 })]),
        }),
      }),
      { expectedRevision: 0 },
    );
  });

  it('discards unsaved edits when confirming 放弃更改离开', async () => {
    renderPanel();
    await click(getByRole(host, 'button', { name: '新建出运计划', exact: true }));
    const editor = getByRole(document.body, 'dialog', { name: '新建出运计划' });
    typeInto(getByRole(editor, 'textbox', { name: '计划备注' }) as HTMLTextAreaElement, '临时备注');

    await click(getByRole(editor, 'button', { name: '取消', exact: true }));
    expect(getByRole(document.body, 'dialog', { name: '离开此页面？' })).toBeTruthy();
    await click(getByRole(document.body, 'button', { name: '放弃更改离开', exact: true }));
    expect(queryByRole(document.body, 'dialog', { name: '离开此页面？' })).toBeNull();
    expect(queryByRole(document.body, 'dialog', { name: '新建出运计划' })).toBeNull();
    expect(store.run).not.toHaveBeenCalled();
  });

  it('pre-indexes plan readiness, pool metrics, factory filtering, and refreshes memoized editor candidate labels on language switch', async () => {
    try {
      setInterfaceLanguage('zh-CN');
      renderPanel();

      const planTable = getByRole(host, 'table', { name: '出运计划列表' });
      expect(planTable.textContent).toContain('华泰成衣厂');
      expect(planTable.textContent).toContain('宏远成衣厂');
      expect(planTable.textContent).toContain('部分就绪');
      expect(planTable.textContent).toContain('1/2 行就绪');
      expect(planTable.textContent).toContain('2 单 · 2 行 · 60 件');

      const poolTable = getByRole(host, 'table', { name: '待发余量池' });
      expect(poolTable.textContent).toContain('PO-101');
      expect(poolTable.textContent).toContain('PO-102');
      // Remaining ordered for l1: 100 - 40 = 60, for l2: 80 - 20 = 60
      expect(poolTable.textContent).toContain('60 件');

      // Filter by factory 宏远成衣厂 -> pool only shows l2
      await click(getByRole(host, 'button', { name: /工厂/ }));
      await click(getByRole(document.body, 'menuitemradio', { name: '宏远成衣厂' }));
      expect(poolTable.textContent).not.toContain('PO-101');
      expect(poolTable.textContent).toContain('PO-102');

      // Reset factory filter and open editor to test dynamic language switch on memoized eligibleCandidates
      await click(getByRole(host, 'button', { name: /工厂/ }));
      await click(getByRole(document.body, 'menuitemradio', { name: '全部工厂' }));
      await click(getByRole(host, 'button', { name: '新建出运计划', exact: true }));
      const editor = getByRole(document.body, 'dialog', { name: '新建出运计划' });
      const select = getByRole(editor, 'combobox', { name: '计划条目 1' }) as HTMLSelectElement;
      const optBefore = [...select.options].find(opt => opt.value === 'prod:o1:l1:p1')?.textContent || '';
      expect(optBefore).toContain('交期 2027-01-10');
      expect(optBefore).toContain('可排 60 件');

      await act(async () => {
        setInterfaceLanguage('en-US');
        await ensureEnglishCatalogue();
      });
      const optEn = [...select.options].find(opt => opt.value === 'prod:o1:l1:p1')?.textContent || '';
      expect(optEn).toContain('Due 2027-01-10');
      expect(optEn).toContain('Schedulable 60 pcs');

      await act(async () => {
        setInterfaceLanguage('zh-CN');
      });
      const optAfter = [...select.options].find(opt => opt.value === 'prod:o1:l1:p1')?.textContent || '';
      expect(optAfter).toContain('交期 2027-01-10');
      expect(optAfter).toContain('可排 60 件');
    } finally {
      act(() => {
        setInterfaceLanguage('zh-CN');
      });
      localStorage.removeItem('bambook.device.locale');
    }
  });

  it('W58: preserves decimal intermediate input states in shipping plan line quantity without coercing mid-keystroke', async () => {
    store.state = seedState();
    renderPanel();
    await click(getByRole(host, 'button', { name: '新建出运计划', exact: true }));
    const editor = getByRole(document.body, 'dialog', { name: '新建出运计划' });
    const qtyInput = editor.querySelector<HTMLInputElement>('input[aria-label="计划数量 1"]')!;
    expect(qtyInput).toBeTruthy();

    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(qtyInput, '12.0');
      qtyInput.dispatchEvent(new Event('input', { bubbles: true }));
    });
    expect(qtyInput.value).toBe('12.0');

    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(qtyInput, '');
      qtyInput.dispatchEvent(new Event('input', { bubbles: true }));
    });
    expect(qtyInput.value).toBe('');
  });

  it('W59A S3: lets logistics collaboratively create/edit/cancel shipping plans while restricting formal shipment conversion to sales', async () => {
    const s = seedState();
    const plan: FulfillmentShippingPlan = {
      id: 'spl-collab-1',
      code: 'SPL-2612-001',
      customerId: 'c1',
      customer: 'Cedar',
      domain: 'garment',
      targetDate: '2027-01-15',
      consignee: 'Cedar DC',
      portOfDischarge: '鹿特丹',
      mode: 'sea',
      lines: [{ orderId: 'o1', lineId: 'l1', quantity: 40 }],
      state: 'planned',
      ownerId: 'logistics-1',
      ownerName: '后勤',
      createdAt: '2026-12-10T10:00:00Z',
      updatedAt: '2026-12-10T10:00:00Z',
    };
    (s.fulfillment as any).shippingPlans = [plan];
    store.state = s;

    // 1. Logistics only (canLogistics=true, business=false): can plan/edit/cancel, cannot convert to formal shipment
    renderPanel({ business: false, canLogistics: true });
    expect(getByRole(host, 'button', { name: '新建出运计划', exact: true })).toBeTruthy();
    expect(getByRole(host, 'button', { name: '编辑', exact: true })).toBeTruthy();
    expect(getByRole(host, 'button', { name: '取消计划', exact: true })).toBeTruthy();
    const poolCheckboxes = getAllByRole(host, 'checkbox');
    expect(poolCheckboxes.length).toBeGreaterThan(0);
    const convertBtn = getByRole(host, 'button', { name: '转正式出运办理', exact: true }) as HTMLButtonElement;
    expect(convertBtn.disabled).toBe(true);
    expect(convertBtn.title).toContain('由业务员发起转正式出运');
    expect(host.textContent).not.toContain('业务员转正式出运');
    await click(convertBtn);
    expect(onConvertToShipment).not.toHaveBeenCalled();

    // 2. Sales (business=true, canLogistics=false): can plan and convert
    renderPanel({ business: true, canLogistics: false });
    const salesConvertBtn = getByRole(host, 'button', { name: '转正式出运办理', exact: true }) as HTMLButtonElement;
    expect(salesConvertBtn.disabled).toBe(false);
    await click(salesConvertBtn);
    expect(onConvertToShipment).toHaveBeenCalledTimes(1);

    // 3. Read-only (business=false, canLogistics=false): no plan mutation or conversion controls
    renderPanel({ business: false, canLogistics: false });
    expect(queryByRole(host, 'button', { name: '新建出运计划', exact: true })).toBeNull();
    expect(queryByRole(host, 'button', { name: '编辑', exact: true })).toBeNull();
    expect(queryByRole(host, 'button', { name: '取消计划', exact: true })).toBeNull();
    expect(queryByRole(host, 'button', { name: '转正式出运办理', exact: true })).toBeNull();
  });

  it('W61-Fix-B: requires a cancellation reason and guards unsaved text in cancel plan dialog', async () => {
    const s = seedState();
    (s.fulfillment as any).shippingPlans = [{
      id: 'spl-cancel-1', code: 'SPL-2612-009', customerId: 'c1', customer: 'Cedar', domain: 'garment',
      targetDate: '2027-01-15', lines: [{ orderId: 'o1', lineId: 'l1', quantity: 20 }], state: 'planned',
      ownerId: 'sales-1', ownerName: '业务', createdAt: '2026-12-10T10:00:00Z', updatedAt: '2026-12-10T10:00:00Z',
    }];
    store.state = s;
    renderPanel({ business: true, canLogistics: false });
    await click(getByRole(host, 'button', { name: '取消计划', exact: true }));
    const dialog = getByRole(document.body, 'dialog');
    const confirmBtn = getByRole(dialog, 'button', { name: '确认取消', exact: true }) as HTMLButtonElement;
    expect(confirmBtn.disabled).toBe(true);
    typeInto(getByRole(dialog, 'textbox', { name: '取消原因' }) as HTMLTextAreaElement, '客户调整交期');
    expect(confirmBtn.disabled).toBe(false);
    await click(getByRole(dialog, 'button', { name: '返回', exact: true }));
    expect(getByRole(document.body, 'dialog', { name: '离开此页面？' })).toBeTruthy();
  });

  it('W67-Fix-B: fills remaining qty for string 0 when selecting candidate and rejects partial unselected rows with user intent', async () => {
    renderPanel();
    await click(getByRole(host, 'button', { name: '新建出运计划', exact: true }));
    const editor = getByRole(document.body, 'dialog', { name: '新建出运计划' });

    // Row 1: enter string '0' before selecting candidate -> should normalize identically to numeric 0 and prefill remaining (60)
    const qty1 = getByRole(editor, 'spinbutton', { name: '计划数量 1' }) as HTMLInputElement;
    typeInto(qty1, '0');
    const select1 = getByRole(editor, 'combobox', { name: '计划条目 1' }) as HTMLSelectElement;
    act(() => {
      select1.value = 'prod:o1:l1:p1';
      select1.dispatchEvent(new Event('change', { bubbles: true }));
    });
    expect(qty1.value).toBe('60');

    // Add row 2 with non-empty quantity/note intent but without selecting an order line -> submit must refuse instead of silently dropping row 2
    await click(getByRole(editor, 'button', { name: '增加条目', exact: true }));
    const qty2 = getByRole(editor, 'spinbutton', { name: '计划数量 2' }) as HTMLInputElement;
    typeInto(qty2, '25');
    await click(getByRole(editor, 'button', { name: '保存计划', exact: true }));
    expect(store.run).not.toHaveBeenCalled();
    expect(editor.textContent).toContain('第 2 条明细已填写数量或备注');

    // Verify indexed remove button removes row 2 and allows clean submit
    await click(getByRole(editor, 'button', { name: '移除第 2 条', exact: true }));
    await click(getByRole(editor, 'button', { name: '保存计划', exact: true }));
    expect(store.run).toHaveBeenCalledTimes(1);
  });

  it('W78-Fix-B: shows fully-scheduled notice with related plans when initialOrderLineId has no remaining qty', async () => {
    const s = store.state!;
    (s.fulfillment as any).shippingPlans = [{
      id: 'sp-full',
      code: 'SP-FULL-01',
      domain: 'garment',
      customerId: 'c1',
      customer: 'Cedar',
      lines: [{ orderId: 'o1', lineId: 'l1', productionId: 'p1', quantity: 100 }],
      targetDate: '2026-12-25',
      mode: 'sea',
      state: 'planned',
      ownerId: 'sales-1',
      ownerName: '业务',
      createdAt: '2026-12-10T10:00:00Z',
      updatedAt: '2026-12-10T10:00:00Z',
    }];
    store.state = { ...s };
    renderPanel({ initialOrderLineId: 'l1' });
    expect(host.textContent).toContain('条目已全部排完');
    expect(host.textContent).toContain('SP-FULL-01');
  });

  it('W80-Fix-A B7: replaces FOB/目的港/目标船期 labels for domestic shipping plans in the list table', () => {
    const s = store.state!;
    (s.orders[0] as any).tradeScope = 'domestic';
    (s.fulfillment as any).shippingPlans = [{
      id: 'sp-dom-1',
      code: 'SP-DOM-01',
      domain: 'garment',
      customerId: 'c1',
      customer: 'Cedar',
      lines: [{ orderId: 'o1', lineId: 'l1', productionId: 'p1', quantity: 20 }],
      targetDate: '2026-12-28',
      consignee: '上海青浦仓',
      portOfDischarge: '',
      state: 'planned',
      ownerId: 'sales-1',
      ownerName: '业务',
      createdAt: '2026-12-10T10:00:00Z',
      updatedAt: '2026-12-10T10:00:00Z',
    }];
    store.state = { ...s };
    renderPanel();
    const planTable = getByRole(host, 'table', { name: '出运计划列表' });
    expect(planTable.textContent).toContain('目标发货日');
    expect(planTable.textContent).toContain('目的地');
    expect(planTable.textContent).toContain('国内物流');
    expect(planTable.textContent).not.toContain('FOB 待定');
    expect(planTable.textContent).not.toContain('目标船期');
    expect(planTable.textContent).not.toContain('目的港');
  });

  it('W83-Fix-B: initialPlanId auto-switches state filter, clears obscuring filters, and highlights the target plan', () => {
    const s = seedState();
    (s.fulfillment as any).shippingPlans.push({
      id: 'spl-converted-target',
      code: 'SPL-CONV-99',
      customerId: 'c2',
      customer: 'Nordic',
      domain: 'garment',
      targetDate: '2027-02-10',
      lines: [{ orderId: 'o1', lineId: 'l1', quantity: 10 }],
      state: 'converted',
      ownerId: 'biz',
      ownerName: '经办人',
      createdAt: '2026-12-10T00:00:00Z',
      updatedAt: '2026-12-10T00:00:00Z',
    });
    store.state = s;
    renderPanel({ initialCustomerId: 'c1', initialPlanId: 'spl-converted-target' });
    const planTable = getByRole(host, 'table', { name: '出运计划列表' });
    expect(planTable.textContent).toContain('SPL-CONV-99');
    const selectedRow = planTable.querySelector('[aria-selected="true"], [data-selected="true"]');
    expect(selectedRow).toBeTruthy();
    expect(selectedRow!.textContent).toContain('SPL-CONV-99');
  });

  it('W83-Fix-B: resets filters, selection, dialogs, and ignores stale async results after workspace switch', async () => {
    store.workspace = { id: 'ws-a', revision: 0 };
    renderPanel({ initialOrderLineId: 'l1' });
    const search = host.querySelector<HTMLInputElement>('input[placeholder*="搜索计划号"]')!;
    typeInto(search, 'COAT');
    expect(search.value).toBe('COAT');

    // Open cancel dialog and start an in-flight cancel
    let finishCancel!: () => void;
    store.run.mockReturnValueOnce(new Promise<void>(resolve => { finishCancel = resolve; }));
    await click(getByRole(host, 'button', { name: '取消计划', exact: true }));
    const dialog = getByRole(document.body, 'dialog');
    typeInto(getByRole(dialog, 'textbox', { name: '取消原因' }) as HTMLTextAreaElement, '切换前原因');
    await click(getByRole(dialog, 'button', { name: '确认取消', exact: true }));

    // Switch workspace before cancel finishes
    store.workspace = { id: 'ws-b', revision: 0 };
    renderPanel({ initialOrderLineId: 'l1' });
    expect(host.querySelector<HTMLInputElement>('input[placeholder*="搜索计划号"]')!.value).toBe('');
    expect(queryByRole(document.body, 'dialog')).toBeNull();

    // Settling old promise must not throw or toast
    await act(async () => { finishCancel(); });
    expect(document.body.textContent).not.toContain('出运计划已取消');
  });

  it('W83-Fix-B: enforces locked disabled buttons with titles, busyRef double-submit guard, and editor qty validation', async () => {
    // 1. locked disables empty state create & row actions with title
    const emptyState = seedState();
    (emptyState.fulfillment as any).shippingPlans = [];
    store.state = emptyState;
    store.saving = true;
    renderPanel();
    const createBtns = getAllByRole(host, 'button', { name: '新建出运计划', exact: true }) as HTMLButtonElement[];
    expect(createBtns.length).toBeGreaterThanOrEqual(2);
    for (const btn of createBtns) {
      expect(btn.disabled).toBe(true);
      expect(btn.title).toBe('正在保存，请稍候');
    }

    // 2. Unlock and verify busyRef prevents double submit + disables add/remove buttons while saving
    store.state = seedState();
    store.saving = false;
    renderPanel();
    await click(getByRole(host, 'button', { name: '新建出运计划', exact: true }));
    const editor = getByRole(document.body, 'dialog', { name: '新建出运计划' });
    const select1 = getByRole(editor, 'combobox', { name: '计划条目 1' }) as HTMLSelectElement;
    act(() => {
      select1.value = 'prod:o1:l1:p1';
      select1.dispatchEvent(new Event('change', { bubbles: true }));
    });
    const qty1 = getByRole(editor, 'spinbutton', { name: '计划数量 1' }) as HTMLInputElement;

    // Max 4 decimals check
    typeInto(qty1, '1.12345');
    await click(getByRole(editor, 'button', { name: '保存计划', exact: true }));
    expect(editor.textContent).toContain('计划数量最多支持 4 位小数');
    expect(store.run).not.toHaveBeenCalled();

    // Garment integer check
    typeInto(qty1, '12.5');
    await click(getByRole(editor, 'button', { name: '保存计划', exact: true }));
    expect(editor.textContent).toContain('成衣计划数量须为整数');
    expect(store.run).not.toHaveBeenCalled();

    // Valid integer -> in-flight busyRef blocks duplicate submit and disables add/remove buttons
    typeInto(qty1, '12');
    await click(getByRole(editor, 'button', { name: '增加条目', exact: true }));
    let resolveSave!: (v: unknown) => void;
    store.run.mockReturnValueOnce(new Promise(resolve => { resolveSave = resolve; }));
    const saveBtn = getByRole(editor, 'button', { name: '保存计划', exact: true });
    await act(async () => {
      saveBtn.click();
      saveBtn.click();
    });
    expect(store.run).toHaveBeenCalledTimes(1);
    expect((getByRole(editor, 'button', { name: '增加条目', exact: true }) as HTMLButtonElement).disabled).toBe(true);
    expect((getByRole(editor, 'button', { name: '移除第 1 条', exact: true }) as HTMLButtonElement).disabled).toBe(true);
    await act(async () => { resolveSave({ result: {} }); });
  });

  it('W83-Fix-B RT: validates hasMoreThan4Decimals accurately for trailing zeros and scientific notation', () => {
    expect(hasMoreThan4Decimals('1.234500')).toBe(false);
    expect(hasMoreThan4Decimals('10.00000')).toBe(false);
    expect(hasMoreThan4Decimals('12000e-5')).toBe(false);
    expect(hasMoreThan4Decimals('1e-11')).toBe(true);
    expect(hasMoreThan4Decimals('+1.00000000001')).toBe(true);
    expect(hasMoreThan4Decimals('1.00001')).toBe(true);
    expect(hasMoreThan4Decimals('0.00004')).toBe(true);
  });

  it('W83-Fix-B RT: allows decimal qty for garment 打 unit, floors 150×1.05=157.5 to 157 for 件 unit, locks cancel body, and sets locked title on save button', async () => {
    // 1. Garment 打 unit allows 1.5
    const s = seedState();
    (s.orders[0] as any).governance.contract.overPercent = 5;
    s.orderLines[0].qty = 150; // 150 * 1.05 = 157.5, minus planned 40 = 117.5 for 件!
    s.orderLines[1] = { ...s.orderLines[1], unit: '打', qty: 30 } as any;
    store.state = s;
    renderPanel();

    await click(getByRole(host, 'button', { name: '新建出运计划', exact: true }));
    let editor = getByRole(document.body, 'dialog', { name: '新建出运计划' });
    const select1 = getByRole(editor, 'combobox', { name: '计划条目 1' }) as HTMLSelectElement;
    act(() => {
      select1.value = 'prod:o1:l1:p1';
      select1.dispatchEvent(new Event('change', { bubbles: true }));
    });
    const qty1 = getByRole(editor, 'spinbutton', { name: '计划数量 1' }) as HTMLInputElement;
    // remaining = 157.5 - 40 = 117.5 -> floored to 117 for 件 unit so direct save passes!
    expect(qty1.value).toBe('117');
    await click(getByRole(editor, 'button', { name: '保存计划', exact: true }));
    expect(store.run).toHaveBeenCalledTimes(1);
    expect(store.run.mock.calls[0][0].payload.lines[0].quantity).toBe(117);

    // 2. 打 unit allows 1.5
    store.run.mockClear();
    await click(getByRole(host, 'button', { name: '新建出运计划', exact: true }));
    editor = getByRole(document.body, 'dialog', { name: '新建出运计划' });
    const select2 = getByRole(editor, 'combobox', { name: '计划条目 1' }) as HTMLSelectElement;
    act(() => {
      select2.value = 'prod:o2:l2:p2';
      select2.dispatchEvent(new Event('change', { bubbles: true }));
    });
    typeInto(getByRole(editor, 'spinbutton', { name: '计划数量 1' }) as HTMLInputElement, '1.5');
    await click(getByRole(editor, 'button', { name: '保存计划', exact: true }));
    expect(store.run).toHaveBeenCalledTimes(1);
    expect(store.run.mock.calls[0][0].payload.lines[0].quantity).toBe(1.5);

    // 3. Edit dialog save button shows locked title when workspace saving is true
    await click(getByRole(host, 'button', { name: '新建出运计划', exact: true }));
    editor = getByRole(document.body, 'dialog', { name: '新建出运计划' });
    store.saving = true;
    renderPanel();
    const saveBtn = getByRole(editor, 'button', { name: '保存计划', exact: true }) as HTMLButtonElement;
    expect(saveBtn.disabled).toBe(true);
    expect(saveBtn.title).toBe('正在保存，请稍候');
    store.saving = false;
    await click(getByRole(editor, 'button', { name: '取消', exact: true }));

    // 4. Cancel dialog fieldset disables textarea while cancelling
    let finishCancel!: () => void;
    store.run.mockReturnValueOnce(new Promise<void>(resolve => { finishCancel = resolve; }));
    await click(getByRole(host, 'button', { name: '取消计划', exact: true }));
    const cancelDialog = getByRole(document.body, 'dialog');
    const reasonArea = getByRole(cancelDialog, 'textbox', { name: '取消原因' }) as HTMLTextAreaElement;
    typeInto(reasonArea, '测试取消锁定');
    await click(getByRole(cancelDialog, 'button', { name: '确认取消', exact: true }));
    expect((cancelDialog.querySelector('fieldset') as HTMLFieldSetElement).disabled).toBe(true);
    await act(async () => { finishCancel(); });
  });

  it('W96 #20: rejects duplicate (orderId, lineId, productionId) rows before submit', async () => {
    store.state = seedState();
    renderPanel();
    await click(getByRole(host, 'button', { name: '新建出运计划', exact: true }));
    const editor = getByRole(document.body, 'dialog', { name: '新建出运计划' });
    const select1 = getByRole(editor, 'combobox', { name: '计划条目 1' }) as HTMLSelectElement;
    act(() => {
      select1.value = 'prod:o1:l1:p1';
      select1.dispatchEvent(new Event('change', { bubbles: true }));
    });
    await click(getByRole(editor, 'button', { name: '增加条目', exact: true }));
    const select2 = getByRole(editor, 'combobox', { name: '计划条目 2' }) as HTMLSelectElement;
    act(() => {
      select2.value = 'prod:o1:l1:p1';
      select2.dispatchEvent(new Event('change', { bubbles: true }));
    });
    await click(getByRole(editor, 'button', { name: '保存计划', exact: true }));
    expect(store.run).not.toHaveBeenCalled();
    expect(editor.textContent).toContain('存在重复的订单条目，请合并或移除重复行');
  });

  it('W146: locks opened expectedRevision on save & cancel dialogs, retries with original revision, handles 0 & missing revision, resets on scope switch, and gates consumedRevisionRef', async () => {
    const prevWorkspace = store.workspace;
    try {
      store.state = seedState();

      // 1. Missing revision (legacy mock) keeps single-arg call
      store.workspace = { id: 'w-legacy' } as any;
      renderPanel();
      await click(getByRole(host, 'button', { name: '新建出运计划', exact: true }));
      const legacyDlg = getByRole(document.body, 'dialog', { name: '新建出运计划' });
      const legacySelect = getByRole(legacyDlg, 'combobox', { name: '计划条目 1' }) as HTMLSelectElement;
      act(() => {
        legacySelect.value = 'prod:o1:l1:p1';
        legacySelect.dispatchEvent(new Event('change', { bubbles: true }));
      });
      store.run.mockResolvedValueOnce({ result: {} });
      await click(getByRole(legacyDlg, 'button', { name: '保存计划', exact: true }));
      expect(store.run).toHaveBeenLastCalledWith(
        expect.objectContaining({ type: 'fulfillment.shippingPlans.save' }),
      );
      expect(store.run.mock.calls.at(-1)!.length).toBe(1);

      // 2. Editor dialog: capture rev=0, advance to 6 before submit, reject keeps dialog & retries with 0
      store.run.mockClear();
      store.workspace = { id: 'w-sp', revision: 0 };
      renderPanel();
      await click(getByRole(host, 'button', { name: '编辑', exact: true }));
      const editDlg = getByRole(document.body, 'dialog', { name: '编辑出运计划 SPL-2612-001' });
      store.workspace = { id: 'w-sp', revision: 6 };
      renderPanel();
      store.run.mockRejectedValueOnce(new Error('计划冲突'));
      await click(getByRole(editDlg, 'button', { name: '保存修改', exact: true }));
      expect(store.run).toHaveBeenLastCalledWith(
        expect.objectContaining({ type: 'fulfillment.shippingPlans.save', payload: expect.objectContaining({ id: 'spl-1' }) }),
        { expectedRevision: 0 },
      );
      expect(getByRole(document.body, 'dialog', { name: '编辑出运计划 SPL-2612-001' })).toBeTruthy();
      store.run.mockResolvedValueOnce({ result: {} });
      await click(getByRole(editDlg, 'button', { name: '保存修改', exact: true }));
      expect(store.run).toHaveBeenLastCalledWith(
        expect.objectContaining({ type: 'fulfillment.shippingPlans.save', payload: expect.objectContaining({ id: 'spl-1' }) }),
        { expectedRevision: 0 },
      );

      // 3. consumedRevisionRef on a fresh scope: success without receipt revision keeps rev=0 consumed; strictly higher rev=2 clears it
      store.workspace = { id: 'w-sp-consumed', revision: 0 };
      renderPanel();
      await click(getByRole(host, 'button', { name: '取消计划', exact: true }));
      const cancelDlg0 = getByRole(document.body, 'dialog', { name: /取消出运计划/ });
      typeInto(getByRole(cancelDlg0, 'textbox', { name: '取消原因' }) as HTMLTextAreaElement, '消费基准');
      store.run.mockResolvedValueOnce({ result: {} });
      await click(getByRole(cancelDlg0, 'button', { name: '确认取消', exact: true }));
      expect(store.run).toHaveBeenLastCalledWith(
        { type: 'fulfillment.shippingPlans.cancel', payload: { id: 'spl-1', reason: '消费基准' } },
        { expectedRevision: 0 },
      );

      store.workspace = { id: 'w-sp-consumed', revision: 0 };
      renderPanel();
      await click(getByRole(host, 'button', { name: '取消计划', exact: true }));
      const cancelDlg1 = getByRole(document.body, 'dialog', { name: /取消出运计划/ });
      typeInto(getByRole(cancelDlg1, 'textbox', { name: '取消原因' }) as HTMLTextAreaElement, '取消测试1');
      store.run.mockResolvedValueOnce({ result: {} });
      await click(getByRole(cancelDlg1, 'button', { name: '确认取消', exact: true }));
      expect(store.run.mock.calls.at(-1)!.length).toBe(1);

      // Advance to revision=2 -> clears consumed, capture rev=2, advance to 9 before submit, fail & retry keeps 2
      store.workspace = { id: 'w-sp-consumed', revision: 2 };
      renderPanel();
      await click(getByRole(host, 'button', { name: '取消计划', exact: true }));
      const cancelDlg2 = getByRole(document.body, 'dialog', { name: /取消出运计划/ });
      typeInto(getByRole(cancelDlg2, 'textbox', { name: '取消原因' }) as HTMLTextAreaElement, '取消测试2');
      store.workspace = { id: 'w-sp-consumed', revision: 9 };
      renderPanel();
      store.run.mockRejectedValueOnce(new Error('取消版本冲突'));
      await click(getByRole(cancelDlg2, 'button', { name: '确认取消', exact: true }));
      expect(store.run).toHaveBeenLastCalledWith(
        { type: 'fulfillment.shippingPlans.cancel', payload: { id: 'spl-1', reason: '取消测试2' } },
        { expectedRevision: 2 },
      );
      expect(getByRole(document.body, 'dialog', { name: /取消出运计划/ })).toBeTruthy();
      store.run.mockResolvedValueOnce({ result: {}, revision: 3 });
      await click(getByRole(cancelDlg2, 'button', { name: '确认取消', exact: true }));
      expect(store.run).toHaveBeenLastCalledWith(
        { type: 'fulfillment.shippingPlans.cancel', payload: { id: 'spl-1', reason: '取消测试2' } },
        { expectedRevision: 2 },
      );

      // 3b. [B1] After consuming rev=0 without receipt revision, opening create/edit dialog while workspace is still 0 MUST keep single-arg call
      store.workspace = { id: 'w-sp-b1', revision: 0 };
      renderPanel();
      await click(getByRole(host, 'button', { name: '取消计划', exact: true }));
      const b1Cancel = getByRole(document.body, 'dialog', { name: /取消出运计划/ });
      typeInto(getByRole(b1Cancel, 'textbox', { name: '取消原因' }) as HTMLTextAreaElement, '消费0');
      store.run.mockResolvedValueOnce({ result: {} });
      await click(getByRole(b1Cancel, 'button', { name: '确认取消', exact: true }));
      expect(store.run).toHaveBeenLastCalledWith(
        { type: 'fulfillment.shippingPlans.cancel', payload: { id: 'spl-1', reason: '消费0' } },
        { expectedRevision: 0 },
      );
      // Workspace still reports revision=0 -> opening editor dialog MUST NOT fall back to workspace.revision=0
      store.workspace = { id: 'w-sp-b1', revision: 0 };
      renderPanel();
      await click(getByRole(host, 'button', { name: '编辑', exact: true }));
      const b1Edit = getByRole(document.body, 'dialog', { name: '编辑出运计划 SPL-2612-001' });
      store.run.mockResolvedValueOnce({ result: {} });
      await click(getByRole(b1Edit, 'button', { name: '保存修改', exact: true }));
      expect(store.run.mock.calls.at(-1)!.length).toBe(1);
      // Also create dialog while rev=0 remains consumed -> single-arg call
      await click(getByRole(host, 'button', { name: '新建出运计划', exact: true }));
      const b1Create = getByRole(document.body, 'dialog', { name: '新建出运计划' });
      const b1Select = getByRole(b1Create, 'combobox', { name: '计划条目 1' }) as HTMLSelectElement;
      act(() => {
        b1Select.value = 'prod:o1:l1:p1';
        b1Select.dispatchEvent(new Event('change', { bubbles: true }));
      });
      store.run.mockResolvedValueOnce({ result: {} });
      await click(getByRole(b1Create, 'button', { name: '保存计划', exact: true }));
      expect(store.run.mock.calls.at(-1)!.length).toBe(1);

      // 4. Scope change closes open cancel dialog cleanly
      await click(getByRole(host, 'button', { name: '取消计划', exact: true }));
      expect(getByRole(document.body, 'dialog', { name: /取消出运计划/ })).toBeTruthy();
      store.workspace = { id: 'w-sp-2', revision: 1 };
      renderPanel();
      expect(queryByRole(document.body, 'dialog', { name: /取消出运计划/ })).toBeNull();
    } finally {
      store.workspace = prevWorkspace;
    }
  });
});
