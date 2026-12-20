// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { getByRole, queryByRole } from '@testing-library/dom';
import { MistRoot, ToastProvider } from '../../../../components/mist';
import { OrderSourceDialog } from './OrderSourceDialog';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

const wsMock = vi.hoisted(() => ({
  run: vi.fn(),
  go: vi.fn(),
  workspace: { id: 'w1' } as { id: string; revision?: number },
}));

const mockState = {
  customers: [{ id: 'c1', name: 'Demo Buyer' }],
  members: [{ userId: 'u1', name: 'Alice', role: 'owner', addedAt: '2026-01-01T00:00:00Z', addedBy: 'u1' }],
  devs: [],
  versions: [],
  market: {
    products: [],
    quotations: [
      {
        id: 'q1',
        code: 'QT-2026-001',
        customerId: 'c1',
        season: 'SS27',
        status: 'Accepted',
        currency: 'USD',
        total: '14400.00',
        lines: [{ id: 'ql1', name: 'Wool Jacket', qty: 120, unit: '件', price: '120.00', productId: '', sourceDevId: '' }],
      },
    ],
  },
};

vi.mock('../runtime/workspace', () => ({
  useMistWorkspace: () => ({ state: mockState, workspace: wsMock.workspace, pending: null, run: wsMock.run }),
}));
vi.mock('../runtime/auth', () => ({
  useOptionalMistSession: () => ({ user: { id: 'u1', name: 'Alice' } }),
}));
vi.mock('../nav', () => ({
  useNav: () => ({ go: wsMock.go }),
}));

let host: HTMLDivElement;
let root: Root;

afterEach(() => {
  if (root) act(() => root.unmount());
  host?.remove();
  document.body.innerHTML = '';
});

it('W121: formats quotation totals in OrderSourceDialog with thousands separators matching formatMoneyCodeAfter', async () => {
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  await act(async () => {
    root.render(
      <MistRoot>
        <ToastProvider>
          <OrderSourceDialog open onClose={vi.fn()} type="garment" canWrite />
        </ToastProvider>
      </MistRoot>,
    );
  });
  const quoteBtn = [...document.querySelectorAll('button')].find(b => b.textContent?.includes('从报价转单'))!;
  await act(async () => quoteBtn.click());
  expect(document.body.textContent).toContain('14,400.00 USD');
  expect(document.body.textContent).not.toContain('14400.00 USD');
});

it('W147: locks opened expectedRevision (incl. 0), retries with original version on failure, honours consumedRevisionRef, and omits invalid revision', async () => {
  wsMock.run.mockReset();
  wsMock.go.mockReset();
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  const onClose = vi.fn();
  const renderDlg = (open: boolean, rev?: number, wsId = 'w1') => {
    wsMock.workspace = { id: wsId, ...(rev === undefined ? {} : { revision: rev }) };
    act(() => root.render(
      <MistRoot><ToastProvider>
        <OrderSourceDialog open={open} onClose={onClose} type="garment" canWrite workspaceRevision={rev} />
      </ToastProvider></MistRoot>,
    ));
  };
  const pickQuoteAndFill = async () => {
    const quoteBtn = [...document.querySelectorAll('button')].find(b => b.textContent?.includes('从报价转单'))!;
    await act(async () => quoteBtn.click());
    const radio = getByRole(document.body, 'radio');
    await act(async () => radio.click());
    const dueInput = getByRole(document.body, 'dialog').querySelector('input[aria-label="订单交期"]') as HTMLInputElement;
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(dueInput, '2026-12-30');
      dueInput.dispatchEvent(new Event('input', { bubbles: true }));
      dueInput.dispatchEvent(new Event('change', { bubbles: true }));
    });
  };

  // 1) Open at rev=0 -> bump to 4 -> failure keeps dialog & retries with 0 -> success with no receipt.revision consumes 0
  renderDlg(true, 0);
  await pickQuoteAndFill();
  renderDlg(true, 4);
  wsMock.run.mockRejectedValueOnce(new Error('版本冲突'));
  await act(async () => getByRole(document.body, 'button', { name: '转为订单草稿' }).click());
  expect(wsMock.run).toHaveBeenLastCalledWith(expect.objectContaining({ type: 'market.quotation.convert' }), { expectedRevision: 0 });
  expect(queryByRole(document.body, 'dialog')).toBeTruthy();

  wsMock.run.mockResolvedValueOnce({ result: { orderId: 'ord-q1' } });
  await act(async () => getByRole(document.body, 'button', { name: '转为订单草稿' }).click());
  expect(wsMock.run).toHaveBeenLastCalledWith(expect.objectContaining({ type: 'market.quotation.convert' }), { expectedRevision: 0 });
  expect(onClose).toHaveBeenCalledTimes(1);

  // 2) Reopen while prop stays 0 (consumed) -> single-arg call
  renderDlg(false, 0);
  renderDlg(true, 0);
  await pickQuoteAndFill();
  wsMock.run.mockResolvedValueOnce({ result: { orderId: 'ord-q2' } });
  await act(async () => getByRole(document.body, 'button', { name: '转为订单草稿' }).click());
  expect(wsMock.run.mock.calls.at(-1)).toHaveLength(1);

  // 3) Strictly greater revision (2 > 0) clears consumed and sends expectedRevision: 2
  renderDlg(false, 2);
  renderDlg(true, 2);
  await pickQuoteAndFill();
  wsMock.run.mockResolvedValueOnce({ revision: 3, result: { orderId: 'ord-q3' } });
  await act(async () => getByRole(document.body, 'button', { name: '转为订单草稿' }).click());
  expect(wsMock.run).toHaveBeenLastCalledWith(expect.objectContaining({ type: 'market.quotation.convert' }), { expectedRevision: 2 });

  // 4) Legacy no-revision workspace -> single-arg call
  renderDlg(false, undefined, 'w-legacy');
  renderDlg(true, undefined, 'w-legacy');
  await pickQuoteAndFill();
  wsMock.run.mockClear();
  wsMock.run.mockResolvedValueOnce({ result: { orderId: 'ord-legacy' } });
  await act(async () => getByRole(document.body, 'button', { name: '转为订单草稿' }).click());
  expect(wsMock.run).toHaveBeenCalledTimes(1);
  expect(wsMock.run.mock.calls[0]).toHaveLength(1);
});

it('W147 S1: ignores late convert response and resets busy/failure when parent forces dialog closed (open=false)', async () => {
  wsMock.run.mockReset();
  wsMock.go.mockReset();
  const onClose = vi.fn();
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  const renderDlg = (open: boolean, rev = 3) => {
    wsMock.workspace = { id: 'w-s1', revision: rev };
    act(() => root.render(
      <MistRoot><ToastProvider>
        <OrderSourceDialog open={open} onClose={onClose} type="garment" canWrite workspaceRevision={rev} />
      </ToastProvider></MistRoot>,
    ));
  };
  let resolveConvert!: (v: unknown) => void;
  wsMock.run.mockImplementationOnce(() => new Promise(res => { resolveConvert = res; }));

  renderDlg(true, 3);
  const quoteBtn = [...document.querySelectorAll('button')].find(b => b.textContent?.includes('从报价转单'))!;
  await act(async () => quoteBtn.click());
  await act(async () => getByRole(document.body, 'radio').click());
  const dueInput = getByRole(document.body, 'dialog').querySelector('input[aria-label="订单交期"]') as HTMLInputElement;
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(dueInput, '2026-12-30');
    dueInput.dispatchEvent(new Event('input', { bubbles: true }));
    dueInput.dispatchEvent(new Event('change', { bubbles: true }));
  });
  await act(async () => getByRole(document.body, 'button', { name: '转为订单草稿' }).click());
  expect(wsMock.run).toHaveBeenCalledTimes(1);

  // Force close while convert is in flight
  renderDlg(false, 3);
  await act(async () => { resolveConvert({ revision: 4, result: { orderId: 'ord-late' } }); });
  expect(onClose).not.toHaveBeenCalled();
  expect(wsMock.go).not.toHaveBeenCalled();
  expect(document.body.textContent).not.toContain('已从报价生成订单草稿');

  // Reopen is not stuck in busy state
  renderDlg(true, 4);
  const quoteBtn2 = [...document.querySelectorAll('button')].find(b => b.textContent?.includes('从报价转单'))!;
  await act(async () => quoteBtn2.click());
  await act(async () => getByRole(document.body, 'radio').click());
  expect((getByRole(document.body, 'button', { name: '转为订单草稿' }) as HTMLButtonElement).disabled).toBe(false);
});
