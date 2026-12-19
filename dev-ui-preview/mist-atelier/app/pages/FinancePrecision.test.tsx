// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { getByRole } from '@testing-library/dom';
import { MistRoot, ToastProvider } from '../../../../components/mist';
import { createMistState } from '../../../../server/src/shared/mistWorkspace';
import { DeductionDialog, PrepaymentMoveDialog } from './FinanceCloseout';
import { AdvanceRequestDialog, BackfillDialog, PlanLinkDialog } from './FinancePayments';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

const fill = (label: string, value: string) => {
  const el = getByRole(document.body, 'spinbutton', { name: label }) as HTMLInputElement;
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(el, value);
    el.dispatchEvent(new Event('input', { bubbles: true }));
  });
};

it('W82-Fix-B: FinanceCloseout DeductionDialog and PrepaymentMoveDialog reject 1.005 via parseMoneyMinor', async () => {
  let seq = 0;
  const state = createMistState({ id: () => `fc-${++seq}`, now: '2026-12-10T02:00:00Z', actorId: 'fin', actorName: '财务' }, 'empty');
  const po = { id: 'po-1', code: 'PO-1', supplierId: 'sup-1', supplier: '示例厂', currency: 'CNY', description: '面料', quantity: 10, unit: '米', state: 'approved' } as any;
  state.fulfillment.purchases = [po];
  state.payables = {
    requests: [],
    bills: [],
    payments: [],
    plans: [],
    deductions: [],
    settlements: [],
    prepaymentMoves: [],
  } as any;
  const bill = { id: 'b-1', code: 'AP-1', invoiceNo: 'INV-1', supplierId: 'sup-1', supplier: '示例厂', currency: 'CNY', open: 100, lines: [] } as any;
  const claim = { id: 'cl-1', code: 'CL-1', supplierId: 'sup-1', recoveries: [{ id: 'rec-1', status: 'agreed', method: 'deduct', agreed: 100, currency: 'CNY' }] } as any;
  (state as any).claims = [claim];
  const execute = vi.fn();

  act(() => root.render(
    <MistRoot><ToastProvider>
      <DeductionDialog bill={bill} state={state} busy={false} allowed failure="" onClose={vi.fn()} execute={execute} onDone={vi.fn()} />
    </ToastProvider></MistRoot>,
  ));
  fill('扣款金额', '1.005');
  const refInput = getByRole(document.body, 'textbox', { name: '扣款依据' }) as HTMLInputElement;
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(refInput, 'DN-1');
    refInput.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await act(async () => { getByRole(document.body, 'button', { name: '登记扣款' }).click(); });
  expect(execute).not.toHaveBeenCalled();

  act(() => root.render(
    <MistRoot><ToastProvider>
      <PrepaymentMoveDialog kind="refund" purchaseId="po-1" state={state} busy={false} allowed failure="" onClose={vi.fn()} execute={execute} onDone={vi.fn()} />
    </ToastProvider></MistRoot>,
  ));
  fill('退款金额', '1.005');
  await act(async () => { getByRole(document.body, 'button', { name: '登记退款' }).click(); });
  expect(execute).not.toHaveBeenCalled();
});

it('W82-Fix-B: FinancePayments rejects 1.005 and guards submit when busy or not allowed', async () => {
  let seq = 0;
  const state = createMistState({ id: () => `fp-${++seq}`, now: '2026-12-10T02:00:00Z', actorId: 'fin', actorName: '财务' }, 'empty');
  const settlement = { id: 'st-1', code: 'ST-1', purchaseId: 'po-1', purchaseCode: 'PO-1', supplier: '示例厂', currency: 'CNY', net: 100, state: 'confirmed' } as any;
  const plan = { id: 'pl-1', code: 'PL-1', stage: 'prepayment', purchaseId: 'po-1', purchaseCode: 'PO-1', supplier: '示例厂', currency: 'CNY', available: 100 } as any;
  const payment = { id: 'pm-1', code: 'PM-1', supplier: '示例厂', currency: 'CNY', amount: 50 } as any;
  const execute = vi.fn();

  act(() => root.render(
    <MistRoot><ToastProvider>
      <AdvanceRequestDialog state={state} settlement={settlement} busy={false} allowed failure="" onClose={vi.fn()} execute={execute} onDone={vi.fn()} />
    </ToastProvider></MistRoot>,
  ));
  fill('不等票申请金额', '1.005');
  const reason = getByRole(document.body, 'textbox', { name: '未收票原因' }) as HTMLTextAreaElement;
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(reason, '票未到');
    reason.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await act(async () => { getByRole(document.body, 'button', { name: '提交审批' }).click(); });
  expect(execute).not.toHaveBeenCalled();

  act(() => root.render(
    <MistRoot><ToastProvider>
      <BackfillDialog state={state} plan={plan} busy={false} allowed={false} failure="" onClose={vi.fn()} execute={execute} onDone={vi.fn()} />
    </ToastProvider></MistRoot>,
  ));
  fill('补登金额', '1.005');
  const submitBackfill = getByRole(document.body, 'button', { name: '确认补登' });
  await act(async () => { submitBackfill.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
  expect(execute).not.toHaveBeenCalled();

  act(() => root.render(
    <MistRoot><ToastProvider>
      <PlanLinkDialog state={state} payment={payment} busy={true} allowed={false} failure="" onClose={vi.fn()} execute={execute} onDone={vi.fn()} />
    </ToastProvider></MistRoot>,
  ));
  await act(async () => { getByRole(document.body, 'button', { name: '确认对应' }).dispatchEvent(new MouseEvent('click', { bubbles: true })); });
  expect(execute).not.toHaveBeenCalled();
});
