// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { getByRole, queryByRole } from '@testing-library/dom';
import { MistRoot, ToastProvider } from '../../../../components/mist';
import { createMistState, type MistOrder, type MistState } from '../../../../server/src/shared/mistWorkspace';
import type { OrderGovernanceFields } from '../../../../server/src/shared/mistOrderGovernance';
import { MistWorkspaceScope } from '../runtime/workspace';
import { OrderSplitMerge } from './OrderSplitMerge';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

type Governed = MistOrder & { governance?: OrderGovernanceFields };

let host: HTMLDivElement;
let root: Root;
let state: MistState;
let orderA: Governed;
let orderB: Governed;
const run = vi.fn();
const go = vi.fn();

const ctx = {
  id: (() => { let i = 0; return () => `sm-${++i}`; })(),
  now: '2026-10-18T02:00:00.000Z',
  actorName: '业务员甲',
  actorId: 'u-1',
};

const click = async (node: Element) => { await act(async () => (node as HTMLElement).click()); };
const type = (node: Element, value: string) => {
  act(() => {
    const proto = node.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : node.tagName === 'SELECT' ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, 'value')!.set!.call(node, value);
    node.dispatchEvent(new Event('input', { bubbles: true }));
    node.dispatchEvent(new Event('change', { bubbles: true }));
  });
};

function makeOrder(id: string, code: string, customerId: string, due: string): Governed {
  return {
    id,
    code,
    customerId,
    customer: '客户甲',
    season: 'SS27',
    type: 'garment',
    currency: 'USD',
    amount: 1000,
    lines: 1,
    due,
    ownerId: 'u-1',
    owner: '业务员甲',
    state: '待确认',
    governance: {
      status: 'draft',
      contract: {
        kind: 'external',
        poNumber: `PO-${code}`,
        paymentMethod: 'TT',
        depositPercent: 30,
        preShipmentPercent: 100,
        paymentNote: '',
        incoterm: 'FOB',
        deliveryPlace: '上海',
        confirmationFileIds: [],
      },
      history: [],
    },
  } as unknown as Governed;
}

beforeEach(() => {
  state = createMistState(ctx, 'empty');
  state.customers.push({ id: 'c1', code: 'C1', name: '客户甲', country: '', city: '', industry: '', owner: '业务员甲', grade: 'A', currency: 'USD', terms: '', incoterm: '', categories: '', creditLimit: 0, since: '2026-01-01' });
  orderA = makeOrder('ord-a', 'SO-A', 'c1', '2026-12-10');
  orderB = makeOrder('ord-b', 'SO-B', 'c1', '2026-12-20');
  state.orders.push(orderA, orderB);
  state.orderLines.push(
    { id: 'ln-a1', orderId: 'ord-a', name: '大衣', style: 'ST-A1', qty: 100, unit: '件', price: 10, img: 'coat' } as any,
    { id: 'ln-b1', orderId: 'ord-b', name: '风衣', style: 'ST-B1', qty: 50, unit: '件', price: 20, img: 'coat' } as any,
  );
  run.mockReset();
  go.mockReset();
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  document.body.innerHTML = '';
});

function render(opts: { rev?: number; order?: Governed; wsId?: string } = {}) {
  const ws = opts.wsId ? { workspace: { id: opts.wsId, ...(opts.rev === undefined ? {} : { revision: opts.rev }) } } : undefined;
  const el = <OrderSplitMerge state={state} order={opts.order ?? orderA} busy={false} run={run} go={go} workspaceRevision={opts.rev} />;
  act(() => root.render(
    <MistRoot><ToastProvider>
      {ws ? <MistWorkspaceScope value={ws as any}>{el}</MistWorkspaceScope> : el}
    </ToastProvider></MistRoot>,
  ));
}

it('W147: locks opened expectedRevision (incl. 0) for order.split and order.merge, retries with original version on failure, advances monotonically, honours consumedRevisionRef, and omits invalid revision', async () => {
  // 1) Split at rev=0 -> background bump to 5 -> failure keeps dialog & retries with 0 -> success receipt.revision=6
  render({ rev: 0, wsId: 'ws-1' });
  await click(getByRole(host, 'button', { name: '拆分订单' }));
  const splitDlg = getByRole(document.body, 'dialog', { name: '拆分 SO-A' });
  type(splitDlg.querySelector('input[type="number"]')!, '40');
  type(getByRole(splitDlg, 'textbox', { name: '拆分原因' }), '分批出运');
  render({ rev: 5, wsId: 'ws-1' });
  run.mockRejectedValueOnce(new Error('版本冲突'));
  await click(getByRole(splitDlg, 'button', { name: '拆分' }));
  expect(run).toHaveBeenLastCalledWith(expect.objectContaining({ type: 'order.split' }), { expectedRevision: 0 });
  expect(getByRole(document.body, 'dialog', { name: '拆分 SO-A' })).toBeTruthy();
  run.mockResolvedValueOnce({ revision: 6, result: { id: 'ord-new-1' } });
  await click(getByRole(splitDlg, 'button', { name: '拆分' }));
  expect(run).toHaveBeenLastCalledWith(expect.objectContaining({ type: 'order.split' }), { expectedRevision: 0 });
  expect(go).toHaveBeenCalledWith('orders/detail', 'ord-new-1');

  // 2) Merge with regressed prop revision (2 < 6) uses monotonic 6; missing receipt.revision marks consumed=6
  render({ rev: 2, wsId: 'ws-1' });
  await click(getByRole(host, 'button', { name: '合并订单' }));
  const mergeDlg = getByRole(document.body, 'dialog', { name: '合并到 SO-A' });
  type(getByRole(mergeDlg, 'combobox', { name: '并入的订单' }), 'ord-b');
  type(getByRole(mergeDlg, 'textbox', { name: '合并原因' }), '合并出运');
  run.mockResolvedValueOnce({ result: {} });
  await click(getByRole(mergeDlg, 'button', { name: '合并' }));
  expect(run).toHaveBeenLastCalledWith(expect.objectContaining({ type: 'order.merge' }), { expectedRevision: 6 });

  // 3) Reopen merge while prop stays 6 (consumed) -> single-arg call (omits expectedRevision)
  render({ rev: 6, wsId: 'ws-1' });
  await click(getByRole(host, 'button', { name: '合并订单' }));
  const mergeDlg2 = getByRole(document.body, 'dialog', { name: '合并到 SO-A' });
  type(getByRole(mergeDlg2, 'combobox', { name: '并入的订单' }), 'ord-b');
  type(getByRole(mergeDlg2, 'textbox', { name: '合并原因' }), '再次合并');
  run.mockResolvedValueOnce({ result: {} });
  await click(getByRole(mergeDlg2, 'button', { name: '合并' }));
  expect(run.mock.calls.at(-1)).toHaveLength(1);

  // 4) Strictly greater revision (7 > 6) clears consumedRevisionRef and sends 7
  render({ rev: 7, wsId: 'ws-1' });
  await click(getByRole(host, 'button', { name: '合并订单' }));
  const mergeDlg3 = getByRole(document.body, 'dialog', { name: '合并到 SO-A' });
  type(getByRole(mergeDlg3, 'combobox', { name: '并入的订单' }), 'ord-b');
  type(getByRole(mergeDlg3, 'textbox', { name: '合并原因' }), '版本推进后合并');
  run.mockResolvedValueOnce({ revision: 8, result: {} });
  await click(getByRole(mergeDlg3, 'button', { name: '合并' }));
  expect(run).toHaveBeenLastCalledWith(expect.objectContaining({ type: 'order.merge' }), { expectedRevision: 7 });

  // 5) Fresh mount with legacy no-revision mock -> single-arg call
  act(() => root.unmount());
  root = createRoot(host);
  render({ rev: undefined, wsId: 'ws-legacy' });
  run.mockClear();
  await click(getByRole(host, 'button', { name: '拆分订单' }));
  const legacyDlg = getByRole(document.body, 'dialog', { name: '拆分 SO-A' });
  type(legacyDlg.querySelector('input[type="number"]')!, '20');
  type(getByRole(legacyDlg, 'textbox', { name: '拆分原因' }), '旧 mock 兼容');
  run.mockResolvedValueOnce({ result: { id: 'ord-legacy' } });
  await click(getByRole(legacyDlg, 'button', { name: '拆分' }));
  expect(run).toHaveBeenCalledTimes(1);
  expect(run.mock.calls[0]).toHaveLength(1);
});

it('W147: closes dialog and ignores late response when order or workspace switches', async () => {
  let resolveSplit!: (v: unknown) => void;
  run.mockImplementationOnce(() => new Promise(res => { resolveSplit = res; }));
  render({ rev: 3, order: orderA, wsId: 'ws-1' });
  await click(getByRole(host, 'button', { name: '拆分订单' }));
  const splitDlg = getByRole(document.body, 'dialog', { name: '拆分 SO-A' });
  type(splitDlg.querySelector('input[type="number"]')!, '10');
  type(getByRole(splitDlg, 'textbox', { name: '拆分原因' }), '切换测试');
  await click(getByRole(splitDlg, 'button', { name: '拆分' }));
  expect(run).toHaveBeenCalledTimes(1);

  render({ rev: 3, order: orderB, wsId: 'ws-1' });
  expect(queryByRole(document.body, 'dialog', { name: '拆分 SO-A' })).toBeNull();
  await act(async () => { resolveSplit({ revision: 9, result: { id: 'ord-late' } }); });
  expect(go).not.toHaveBeenCalled();
});

it('W147 N1: reads and clears ackRevision strictly from MistWorkspaceScope context when workspaceRevision prop is omitted', async () => {
  const renderFromCtx = (rev: number) => {
    act(() => root.render(
      <MistRoot><ToastProvider>
        <MistWorkspaceScope value={{ workspace: { id: 'ws-ctx', revision: rev } } as any}>
          <OrderSplitMerge state={state} order={orderA} busy={false} run={run} go={go} />
        </MistWorkspaceScope>
      </ToastProvider></MistRoot>,
    ));
  };

  // Context rev=1 -> receipt.revision=5 sets ackRevision=5
  renderFromCtx(1);
  await click(getByRole(host, 'button', { name: '拆分订单' }));
  let dlg = getByRole(document.body, 'dialog', { name: '拆分 SO-A' });
  type(dlg.querySelector('input[type="number"]')!, '10');
  type(getByRole(dlg, 'textbox', { name: '拆分原因' }), 'ctx ack 1');
  run.mockResolvedValueOnce({ revision: 5, result: { id: 'ord-ctx-1' } });
  await click(getByRole(dlg, 'button', { name: '拆分' }));
  expect(run).toHaveBeenLastCalledWith(expect.objectContaining({ type: 'order.split' }), { expectedRevision: 1 });

  // Stale context rev=3 (<5) still sends monotonic ackRevision 5
  renderFromCtx(3);
  await click(getByRole(host, 'button', { name: '拆分订单' }));
  dlg = getByRole(document.body, 'dialog', { name: '拆分 SO-A' });
  type(dlg.querySelector('input[type="number"]')!, '10');
  type(getByRole(dlg, 'textbox', { name: '拆分原因' }), 'ctx ack 2');
  run.mockResolvedValueOnce({ revision: 6, result: { id: 'ord-ctx-2' } });
  await click(getByRole(dlg, 'button', { name: '拆分' }));
  expect(run).toHaveBeenLastCalledWith(expect.objectContaining({ type: 'order.split' }), { expectedRevision: 5 });

  // Context catches up to 6 (clears ackRevision=6) then advances to 8 -> sends 8
  renderFromCtx(6);
  renderFromCtx(8);
  await click(getByRole(host, 'button', { name: '拆分订单' }));
  dlg = getByRole(document.body, 'dialog', { name: '拆分 SO-A' });
  type(dlg.querySelector('input[type="number"]')!, '10');
  type(getByRole(dlg, 'textbox', { name: '拆分原因' }), 'ctx ack 3');
  run.mockResolvedValueOnce({ revision: 9, result: { id: 'ord-ctx-3' } });
  await click(getByRole(dlg, 'button', { name: '拆分' }));
  expect(run).toHaveBeenLastCalledWith(expect.objectContaining({ type: 'order.split' }), { expectedRevision: 8 });
});
