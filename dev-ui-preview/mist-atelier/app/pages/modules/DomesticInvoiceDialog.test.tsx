// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getByLabelText, getByRole, queryByRole, within } from '@testing-library/dom';
import { MistRoot, ToastProvider } from '../../../../../components/mist';
import { PageNavigationGuardContext, usePageNavigationController } from '../../../../../components/mist/pageNavigation';
import { applyMistCommand, createMistState, type MistContext, type MistOrder, type MistState } from '../../../../../server/src/shared/mistWorkspace';
import { orderInvoiceCapProblem } from '../../../../../server/src/shared/mistOrderClosure';
const wsMock = vi.hoisted(() => ({ workspace: { id: 'ws-1', revision: 1 } as { id: string; revision: number } | undefined }));
vi.mock('../../runtime/workspace', () => ({ useMistWorkspace: () => wsMock }));
import { DomesticInvoiceDialog, orderRemainingMinor, type DomesticInvoiceDialogProps } from './DomesticInvoiceDialog';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;
let ctx: MistContext;

function makeDomesticState(opts?: {
  qty?: number;
  price?: number;
  overPercent?: number | null;
  plannedQty?: number;
  approvedOverShipQty?: number;
  activeInvoiced?: number;
  voidedInvoiced?: number;
}) {
  let seq = 0;
  ctx = { id: () => `dom-inv-${++seq}`, actorName: '财务', actorId: 'fin-1', now: '2026-10-18T02:00:00.000Z' };
  const state = createMistState(ctx, 'empty');
  const qty = opts?.qty ?? 100;
  const price = opts?.price ?? 113.33;
  const order: MistOrder = {
    id: 'ord-dom-1',
    code: 'SO-DOM-2026-001',
    type: 'garment',
    tradeScope: 'domestic',
    customerId: 'cust-1',
    customer: '华东品牌商',
    season: '26AW',
    lines: 1,
    qty,
    amount: Math.round(qty * price * 100) / 100,
    currency: 'CNY',
    due: '2026-12-01',
    progress: 0,
    state: '已生效',
    tone: 'ok',
    owner: '沈禾',
    ownerId: 'u-1',
    img: 'coat',
    checklist: [],
    handoffAt: null,
    createdAt: ctx.now,
    updatedAt: ctx.now,
    governance: {
      status: 'approved',
      contract: {
        kind: 'external',
        poNumber: 'PO-DOM-1',
        deliveryPlace: '上海仓库',
        paymentNote: '月结30天',
        confirmationFileIds: ['f-1'],
        ...(opts?.overPercent !== undefined ? { overPercent: opts.overPercent } : {}),
      },
    } as any,
  };
  const line = {
    id: 'line-dom-1',
    orderId: order.id,
    style: 'ST-01',
    name: '羊毛大衣',
    spec: 'L',
    qty,
    unit: '件',
    price,
    amount: Math.round(qty * price * 100) / 100,
    done: 0,
    due: '2026-12-01',
    ...(opts?.approvedOverShipQty
      ? {
          overShips: [
            {
              id: 'os-1',
              status: 'approved' as const,
              quantity: opts.approvedOverShipQty,
              ordered: qty,
              max: qty * (1 + (opts?.overPercent ?? 0) / 100),
              excess: opts.approvedOverShipQty - qty,
              reason: '客户确认追加实发',
              requesterId: 'u-1',
              requesterName: '沈禾',
              requestedAt: ctx.now,
              reviewerIds: ['mgr-1'],
            },
          ],
        }
      : {}),
  };
  state.orders.push(order);
  state.orderLines.push(line as any);
  if (opts?.plannedQty && opts.plannedQty > 0) {
    state.fulfillment.shipments.push({
      id: 'shp-dom-1',
      code: 'SHP-DOM-001',
      tradeScope: 'domestic',
      state: 'departed',
      customerId: 'cust-1',
      customer: '华东品牌商',
      plannedDate: '2026-10-15',
      createdAt: ctx.now,
      lines: [{ orderId: order.id, lineId: line.id, quantity: opts.plannedQty }],
    } as any);
  }
  if (opts?.activeInvoiced && opts.activeInvoiced > 0) {
    state.invoices.push({
      id: 'inv-active-1',
      code: 'DVI-2026-001',
      orderId: order.id,
      order: order.code,
      customerId: 'cust-1',
      customer: '华东品牌商',
      due: '2026-11-30',
      issuedAt: '2026-10-10',
      amount: opts.activeInvoiced,
      open: opts.activeInvoiced,
      currency: 'CNY',
      financeStatus: 'confirmed',
      invoiceKind: 'domestic_vat',
      vatRate: 13,
      taxAmount: 0,
    } as any);
  }
  if (opts?.voidedInvoiced && opts.voidedInvoiced > 0) {
    state.invoices.push({
      id: 'inv-void-1',
      code: 'DVI-2026-002',
      orderId: order.id,
      order: order.code,
      customerId: 'cust-1',
      customer: '华东品牌商',
      due: '2026-11-30',
      issuedAt: '2026-10-10',
      amount: opts.voidedInvoiced,
      open: 0,
      currency: 'CNY',
      financeStatus: 'confirmed',
      voidedAt: '2026-10-11T00:00:00.000Z',
      invoiceKind: 'domestic_vat',
      vatRate: 13,
      taxAmount: 0,
    } as any);
  }
  return { state, order };
}

function setInput(node: HTMLInputElement, value: string) {
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(node, value);
    node.dispatchEvent(new Event('input', { bubbles: true }));
    node.dispatchEvent(new Event('change', { bubbles: true }));
  });
}

beforeEach(() => {
  wsMock.workspace = { id: 'ws-1', revision: 1 };
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-10-18T02:00:00.000Z'));
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  document.body.innerHTML = '';
  vi.useRealTimers();
});

describe('W28 DomesticInvoiceDialog overflow cap alignment & useUnsavedGuard', () => {
  it('aligns orderRemainingMinor strictly with server mistOrderClosure (no overflow, legal overflow, approved overShip, capped unapproved excess)', () => {
    // 1) 无溢装发运时严格等于 100% 原合同额
    const base = makeDomesticState({ qty: 100, price: 113.33, overPercent: 5 });
    expect(orderRemainingMinor(base.state, base.order)).toBe(1133300);
    expect(orderInvoiceCapProblem(base.state, base.order, { amount: 11333.00, allowShippedOverTolerance: true })).toBeNull();
    expect(orderInvoiceCapProblem(base.state, base.order, { amount: 11333.01, allowShippedOverTolerance: true })).toBe('total');

    // 2) 合法溢装实发（planned = 104 <= max 105）放行至实发总额 104 * 113.33 = 11786.32
    const overflow = makeDomesticState({ qty: 100, price: 113.33, overPercent: 5, plannedQty: 104 });
    expect(orderRemainingMinor(overflow.state, overflow.order)).toBe(1178632);
    expect(orderInvoiceCapProblem(overflow.state, overflow.order, { amount: 11786.32, allowShippedOverTolerance: true })).toBeNull();
    expect(orderInvoiceCapProblem(overflow.state, overflow.order, { amount: 11786.33, allowShippedOverTolerance: true })).toBe('total');

    // 3) 经理批准超量额度 108，实发 112 仍严格封顶在已批准上限 108（108 * 113.33 = 12239.64），且仅扣减有效发票不扣作废票
    const approvedCap = makeDomesticState({
      qty: 100,
      price: 113.33,
      overPercent: 5,
      plannedQty: 112,
      approvedOverShipQty: 108,
      activeInvoiced: 5000.00,
      voidedInvoiced: 3000.00,
    });
    expect(orderRemainingMinor(approvedCap.state, approvedCap.order)).toBe(723964);
    expect(orderInvoiceCapProblem(approvedCap.state, approvedCap.order, { amount: 7239.64, allowShippedOverTolerance: true })).toBeNull();
    expect(orderInvoiceCapProblem(approvedCap.state, approvedCap.order, { amount: 7239.65, allowShippedOverTolerance: true })).toBe('total');
  });

  it('pre-fills and submits the full legal overflow amount cleanly against applyMistCommand, while blocking 1 cent above cap', async () => {
    const { state, order } = makeDomesticState({ qty: 100, price: 113.33, overPercent: 5, plannedQty: 104 });
    const onClose = vi.fn();
    const onSubmit = vi.fn(async command => {
      const res = applyMistCommand(state, command, ctx);
      expect(res.result.invoiceId).toBeTruthy();
    });

    act(() => {
      root.render(
        <MistRoot>
          <ToastProvider>
            <DomesticInvoiceDialog open state={state} initialOrderId={order.id} onClose={onClose} onSubmit={onSubmit} />
          </ToastProvider>
        </MistRoot>,
      );
    });

    const dialog = getByRole(document.body, 'dialog', { name: '开具国内含税发票' });
    const amountInput = getByLabelText(dialog, '含税总额（CNY）') as HTMLInputElement;
    expect(amountInput.value).toBe('11786.32');

    // 超 1 分仍被准确拦截
    setInput(amountInput, '11786.33');
    await act(async () => getByRole(dialog, 'button', { name: '开具国内发票' }).click());
    expect(onSubmit).not.toHaveBeenCalled();
    expect(dialog.textContent).toContain('11,786.32 CNY');

    // 填合法实发总额 11786.32 成功提交并通过服务端命令校验
    setInput(amountInput, '11786.32');
    await act(async () => getByRole(dialog, 'button', { name: '开具国内发票' }).click());
    expect(onSubmit).toHaveBeenCalledTimes(1);
    expect(onSubmit.mock.calls[0][0]).toEqual({
      type: 'finance.domesticInvoice.issue',
      payload: expect.objectContaining({
        orderId: order.id,
        amount: 11786.32,
        vatRate: 13,
      }),
    });
  });

  it('guards DomesticInvoiceDialog with useUnsavedGuard across clean exit, revert-to-clean, dirty blocks, failure restore, and success release', async () => {
    const { state, order } = makeDomesticState({ qty: 100, price: 100, overPercent: 5, plannedQty: 103 });
    let navAttempt: ((fn: () => void) => void) | undefined;
    let setDialogProps!: React.Dispatch<React.SetStateAction<Partial<DomesticInvoiceDialogProps>>>;
    const onClose = vi.fn();
    const onSubmit = vi.fn();

    function Host() {
      const nav = usePageNavigationController();
      navAttempt = nav.attempt;
      const [props, setProps] = React.useState<Partial<DomesticInvoiceDialogProps>>({ open: true });
      setDialogProps = setProps;
      return (
        <MistRoot>
          <ToastProvider>
            <PageNavigationGuardContext.Provider value={nav.register}>
              <DomesticInvoiceDialog
                open={props.open ?? true}
                state={state}
                busy={props.busy ?? false}
                failure={props.failure ?? ''}
                initialOrderId={order.id}
                onClose={() => { onClose(); setProps(p => ({ ...p, open: false })); }}
                onSubmit={onSubmit}
              />
            </PageNavigationGuardContext.Provider>
          </ToastProvider>
        </MistRoot>
      );
    }

    act(() => root.render(<Host />));

    // 1) 干净态：beforeunload / 站内导航 / 取消均不误弹
    let dialog = getByRole(document.body, 'dialog', { name: '开具国内含税发票' });
    const cleanUnload = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(cleanUnload);
    expect(cleanUnload.defaultPrevented).toBe(false);
    const cleanNav = vi.fn();
    await act(async () => navAttempt!(cleanNav));
    expect(cleanNav).toHaveBeenCalledTimes(1);
    await act(async () => within(dialog).getByRole('button', { name: '取消' }).click());
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(queryByRole(document.body, 'dialog', { name: '离开此页面？' })).toBeNull();

    // 2) 重新打开，改脏后再还原为原值 -> 恢复干净态，关闭不误弹
    act(() => setDialogProps({ open: true }));
    dialog = getByRole(document.body, 'dialog', { name: '开具国内含税发票' });
    const noteInput = getByLabelText(dialog, '备注') as HTMLInputElement;
    setInput(noteInput, '溢装实发开票');
    setInput(noteInput, '');
    await act(async () => within(dialog).getByRole('button', { name: '取消' }).click());
    expect(onClose).toHaveBeenCalledTimes(2);
    expect(queryByRole(document.body, 'dialog', { name: '离开此页面？' })).toBeNull();

    // 3) 改脏后拦截 beforeunload、站内导航、Escape 与取消
    act(() => setDialogProps({ open: true }));
    dialog = getByRole(document.body, 'dialog', { name: '开具国内含税发票' });
    setInput(getByLabelText(dialog, '备注') as HTMLInputElement, '含税专票');

    const dirtyUnload = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(dirtyUnload);
    expect(dirtyUnload.defaultPrevented).toBe(true);

    const blockedNav = vi.fn();
    await act(async () => navAttempt!(blockedNav));
    expect(blockedNav).not.toHaveBeenCalled();
    let confirm = getByRole(document.body, 'dialog', { name: '离开此页面？' });
    await act(async () => within(confirm).getByRole('button', { name: '继续编辑' }).click());

    await act(async () => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    confirm = getByRole(document.body, 'dialog', { name: '离开此页面？' });
    await act(async () => within(confirm).getByRole('button', { name: '继续编辑' }).click());

    // 4) 提交失败后 restore() 恢复守卫并显示错误 Banner
    onSubmit.mockRejectedValueOnce(new Error('开票日期已结账'));
    await act(async () => within(dialog).getByRole('button', { name: '开具国内发票' }).click());
    expect(dialog.textContent).toContain('开票日期已结账');
    const failUnload = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(failUnload);
    expect(failUnload.defaultPrevented).toBe(true);
    await act(async () => within(dialog).getByRole('button', { name: '取消' }).click());
    confirm = getByRole(document.body, 'dialog', { name: '离开此页面？' });
    await act(async () => within(confirm).getByRole('button', { name: '继续编辑' }).click());

    // 5) 提交成功后 release() 放行关闭且不再拦截 beforeunload
    onSubmit.mockImplementationOnce(async () => {
      setDialogProps(p => ({ ...p, open: false }));
    });
    await act(async () => within(dialog).getByRole('button', { name: '开具国内发票' }).click());
    expect(queryByRole(document.body, 'dialog', { name: '开具国内含税发票' })).toBeNull();
    const afterUnload = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(afterUnload);
    expect(afterUnload.defaultPrevented).toBe(false);
  });

  it('W85-Fix-C: degrades safely on corrupt amount/qty, locks double-submit with busyRef, resets on workspace switch, and sets disabled button title', async () => {
    const corrupt = makeDomesticState({ qty: 100, price: 113.33 });
    corrupt.state.invoices.push({
      id: 'inv-bad',
      code: 'DVI-BAD',
      orderId: corrupt.order.id,
      order: corrupt.order.code,
      customerId: 'cust-1',
      customer: '华东品牌商',
      due: '2026-11-30',
      issuedAt: '2026-10-10',
      amount: Number.NaN,
      open: 0,
      currency: 'CNY',
      financeStatus: 'confirmed',
      invoiceKind: 'domestic_vat',
      vatRate: 13,
      taxAmount: 0,
    } as any);
    expect(orderRemainingMinor(corrupt.state, corrupt.order)).toBeNull();

    const onSubmit = vi.fn();
    act(() => {
      root.render(
        <MistRoot>
          <ToastProvider>
            <DomesticInvoiceDialog open state={corrupt.state} initialOrderId={corrupt.order.id} onClose={vi.fn()} onSubmit={onSubmit} />
          </ToastProvider>
        </MistRoot>,
      );
    });
    let dialog = getByRole(document.body, 'dialog', { name: '开具国内含税发票' });
    expect(dialog.textContent).toContain('—');
    expect(dialog.textContent).toContain('可开额度计算失败');
    const submitBtn = getByRole(dialog, 'button', { name: '开具国内发票' }) as HTMLButtonElement;
    expect(submitBtn.disabled).toBe(true);
    expect(submitBtn.title).toBe('订单金额或数量数据异常，暂无法开票');
    expect(onSubmit).not.toHaveBeenCalled();

    // busyRef double-submit guard + workspace switch resets form & ignores stale rejection
    const { state, order } = makeDomesticState({ qty: 100, price: 100 });
    let rejectPending!: (err: Error) => void;
    const pendingSubmit = vi.fn(() => new Promise<void>((_, reject) => { rejectPending = reject; }));
    wsMock.workspace = { id: 'ws-2', revision: 1 };
    act(() => {
      root.render(
        <MistRoot>
          <ToastProvider>
            <DomesticInvoiceDialog open state={state} initialOrderId={order.id} onClose={vi.fn()} onSubmit={pendingSubmit} />
          </ToastProvider>
        </MistRoot>,
      );
    });
    dialog = getByRole(document.body, 'dialog', { name: '开具国内含税发票' });
    setInput(getByLabelText(dialog, '备注') as HTMLInputElement, '旧工作区备注');
    const activeSubmitBtn = getByRole(dialog, 'button', { name: '开具国内发票' }) as HTMLButtonElement;
    await act(async () => {
      activeSubmitBtn.click();
      activeSubmitBtn.click();
    });
    expect(pendingSubmit).toHaveBeenCalledTimes(1);

    wsMock.workspace = { id: 'ws-3', revision: 1 };
    act(() => {
      root.render(
        <MistRoot>
          <ToastProvider>
            <DomesticInvoiceDialog open state={state} initialOrderId={order.id} onClose={vi.fn()} onSubmit={pendingSubmit} />
          </ToastProvider>
        </MistRoot>,
      );
    });
    dialog = getByRole(document.body, 'dialog', { name: '开具国内含税发票' });
    expect((getByLabelText(dialog, '备注') as HTMLInputElement).value).toBe('');
    await act(async () => { rejectPending(new Error('旧工作区迟到失败')); });
    expect(dialog.textContent).not.toContain('旧工作区迟到失败');
  });

  it('W85-Fix-C B2: orderRemainingMinor returns null for negative qty, price, or planned shipment qty on single-line and multi-line orders', () => {
    const negQty = makeDomesticState({ qty: -5, price: 100 });
    expect(orderRemainingMinor(negQty.state, negQty.order)).toBeNull();

    const negPrice = makeDomesticState({ qty: 10, price: -1 });
    expect(orderRemainingMinor(negPrice.state, negPrice.order)).toBeNull();

    const negPlanned = makeDomesticState({ qty: 10, price: 100, plannedQty: 5 });
    negPlanned.state.fulfillment.shipments[0].lines[0].quantity = -2;
    expect(orderRemainingMinor(negPlanned.state, negPlanned.order)).toBeNull();

    const multi = makeDomesticState({ qty: 10, price: 100 });
    multi.state.orderLines.push({
      id: 'line-dom-2',
      orderId: multi.order.id,
      style: 'ST-02',
      name: '围巾',
      spec: 'F',
      qty: -1,
      unit: '条',
      price: 50,
      amount: -50,
      done: 0,
      due: '2026-12-01',
    } as any);
    expect(orderRemainingMinor(multi.state, multi.order)).toBeNull();
  });

  it('W96 NICE: auto-selects first order when orders load after dialog opens empty', () => {
    const emptyCtx = { id: () => 'empty-1', actorName: '财务', actorId: 'fin-1', now: '2026-10-18T02:00:00.000Z' };
    const emptyState = createMistState(emptyCtx, 'empty');
    wsMock.workspace = { id: 'ws-w96', revision: 1 };
    act(() => {
      root.render(
        <MistRoot>
          <ToastProvider>
            <DomesticInvoiceDialog open state={emptyState} onClose={vi.fn()} onSubmit={vi.fn()} />
          </ToastProvider>
        </MistRoot>,
      );
    });
    let dialog = getByRole(document.body, 'dialog', { name: '开具国内含税发票' });
    expect(dialog.textContent).toContain('暂无可开票的纯内销订单');

    const { state, order } = makeDomesticState({ qty: 100, price: 50 });
    act(() => {
      root.render(
        <MistRoot>
          <ToastProvider>
            <DomesticInvoiceDialog open state={state} onClose={vi.fn()} onSubmit={vi.fn()} />
          </ToastProvider>
        </MistRoot>,
      );
    });
    dialog = getByRole(document.body, 'dialog', { name: '开具国内含税发票' });
    const orderSelect = getByLabelText(dialog, '内销订单') as HTMLSelectElement;
    expect(orderSelect.value).toBe(order.id);
    expect((getByLabelText(dialog, '含税总额（CNY）') as HTMLInputElement).value).toBe('5000.00');
  });

  it('W166: localizes domestic order remaining option label in en-US while preserving customer name verbatim', async () => {
    const { setInterfaceLanguage, ensureEnglishCatalogue } = await import('../../../../../services/interfaceLanguage');
    const { state, order } = makeDomesticState({ qty: 10, price: 100 });
    order.customer = '确认关闭';
    wsMock.workspace = { id: 'ws-w166', revision: 1 };
    try {
      await act(async () => {
        setInterfaceLanguage('en-US');
        await ensureEnglishCatalogue();
      });
      act(() => {
        root.render(
          <MistRoot>
            <ToastProvider>
              <DomesticInvoiceDialog open state={state} initialOrderId={order.id} onClose={vi.fn()} onSubmit={vi.fn()} />
            </ToastProvider>
          </MistRoot>,
        );
      });
      const dialog = getByRole(document.body, 'dialog', { name: 'Issue domestic VAT invoice' });
      const option = [...dialog.querySelectorAll('option')].find(el => el.value === order.id)!;
      expect(option.textContent).toBe(`${order.code} · 确认关闭 · bal 1,000.00 CNY`);
    } finally {
      act(() => { setInterfaceLanguage('zh-CN'); });
      localStorage.removeItem('bambook.device.locale');
    }
  });

  it('W178: formats shipment createdAt with Shanghai businessDate and preserves colliding option label in en-US', async () => {
    const { setInterfaceLanguage, ensureEnglishCatalogue, uiText } = await import('../../../../../services/interfaceLanguage');
    const { state, order } = makeDomesticState({ qty: 10, price: 100 });
    const line = state.orderLines[0];
    state.fulfillment.shipments.push({
      id: 'ship-w178',
      code: '待归属',
      tradeScope: 'domestic',
      state: 'departed',
      customerId: order.customerId,
      customer: order.customer,
      plannedDate: '',
      createdAt: '2026-10-01T16:30:00.000Z',
      lines: [{ orderId: order.id, lineId: line.id, quantity: 10 }],
    } as any);
    wsMock.workspace = { id: 'ws-w178', revision: 1 };
    try {
      await act(async () => {
        setInterfaceLanguage('en-US');
        await ensureEnglishCatalogue();
      });
      expect(uiText('待归属 · 2026-10-02')).toBe('Unassigned · 2026-10-02');
      act(() => {
        root.render(
          <MistRoot>
            <ToastProvider>
              <DomesticInvoiceDialog open state={state} initialOrderId={order.id} onClose={vi.fn()} onSubmit={vi.fn()} />
            </ToastProvider>
          </MistRoot>,
        );
      });
      const dialog = getByRole(document.body, 'dialog', { name: 'Issue domestic VAT invoice' });
      const option = [...dialog.querySelectorAll('option')].find(el => el.value === 'ship-w178')!;
      expect(option.textContent).toBe('待归属 · 2026-10-02');
    } finally {
      act(() => { setInterfaceLanguage('zh-CN'); });
      localStorage.removeItem('bambook.device.locale');
    }
  });
});
