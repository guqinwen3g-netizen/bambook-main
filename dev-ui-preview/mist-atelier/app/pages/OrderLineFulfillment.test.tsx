// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { MistRoot, ToastProvider } from '../../../../components/mist';
import { createMistState, type MistOrder, type MistOrderLine } from '../../../../server/src/shared/mistWorkspace';
import { ensureEnglishCatalogue, setInterfaceLanguage } from '../../../../services/interfaceLanguage';
import { OrderLineFulfillment } from './OrderLineFulfillment';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;

afterEach(() => {
  if (root) act(() => root.unmount());
  host?.remove();
  document.body.innerHTML = '';
  setInterfaceLanguage('zh-CN');
});

function buildFixture(unit: string, plannedQty: number, departedQty: number) {
  let seq = 0;
  const state = createMistState({ id: () => `olf-${++seq}`, now: '2026-11-15T00:00:00Z', actorName: 'owner' } as any, 'empty');
  const line: MistOrderLine = {
    id: 'line-1',
    style: 'ST-01',
    name: 'Sample Item',
    qty: 100,
    unit,
    price: 10,
    tolerance: { over: 5, under: 5 },
  } as MistOrderLine;
  const order = {
    id: 'ord-1',
    code: 'SO-2026-001',
    type: 'garment' as const,
    customer: 'Demo Buyer',
    customerId: 'c1',
    currency: 'USD',
    state: '生产中',
    due: '2026-12-30',
    lines: [line],
    governance: { status: 'approved', contract: { kind: 'po', poNumber: 'PO-1', overPercent: 5, shortPercent: 5 } },
  } as unknown as MistOrder & { governance?: any };
  state.orders = [order];
  state.fulfillment!.shipments = [
    {
      id: 'sh-1',
      code: 'SH-001',
      orderId: 'ord-1',
      state: 'departed',
      plannedDate: '2026-12-01',
      lines: [{ lineId: 'line-1', quantity: plannedQty }],
      departure: departedQty > 0 ? { at: '2026-12-01T00:00:00Z', by: 'Ops' } : undefined,
    } as any,
  ];
  return { state, order, line };
}

it('W121: translates units with uiUnit in en-US and avoids dangling spaces for empty-display units without mutating raw line.unit', async () => {
  try {
    setInterfaceLanguage('en-US');
    await ensureEnglishCatalogue();

    // 1) '件' -> 'pcs'
    const pcs = buildFixture('件', 120, 120);
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
    await act(async () => root.render(<MistRoot><ToastProvider><OrderLineFulfillment state={pcs.state} order={pcs.order} line={pcs.line} go={vi.fn()} /></ToastProvider></MistRoot>));
    expect(host.querySelector('[data-line-range]')?.textContent).toBe('95 – 105 pcs');
    expect(host.querySelector('[data-line-verdict="over"]')?.textContent).toBe('Exceeds overfill limit 15 pcs');
    expect(host.textContent).toContain('100 pcs');
    expect(host.textContent).toContain('120 pcs');
    expect(pcs.line.unit).toBe('件');

    // 2) '个' -> 'pcs' via uiUnit without mutating raw line.unit
    const ea = buildFixture('个', 120, 0);
    await act(async () => root.render(<MistRoot><ToastProvider><OrderLineFulfillment state={ea.state} order={ea.order} line={ea.line} go={vi.fn()} /></ToastProvider></MistRoot>));
    expect(host.querySelector('[data-line-range]')?.textContent).toBe('95 – 105 pcs');
    expect(host.querySelector('[data-line-verdict="over"]')?.textContent).toBe('Exceeds overfill limit 15 pcs');
    expect(ea.line.unit).toBe('个');

    // 3) '项' -> 'items' via uiUnit (W122) without mutating raw line.unit
    const item = buildFixture('项', 120, 80);
    const onCloseLine = vi.fn().mockResolvedValue({});
    await act(async () => root.render(<MistRoot><ToastProvider><OrderLineFulfillment state={item.state} order={item.order} line={item.line} go={vi.fn()} onCloseLine={onCloseLine} /></ToastProvider></MistRoot>));
    expect(host.querySelector('[data-line-range]')?.textContent).toBe('95 – 105 items');
    expect(host.querySelector('[data-line-verdict="over"]')?.textContent).toBe('Exceeds overfill limit 15 items');
    expect(host.querySelector('.mist-num')?.textContent).toBe('120 items');
    expect(host.textContent).toContain('Close based on departed 120 items');
    expect(host.textContent).not.toContain('  ');
    expect(item.line.unit).toBe('项');

    // 3b) empty displayUnit ('') in en-US: zero dangling spaces
    const blank = buildFixture('', 120, 80);
    await act(async () => root.render(<MistRoot><ToastProvider><OrderLineFulfillment state={blank.state} order={blank.order} line={blank.line} go={vi.fn()} onCloseLine={onCloseLine} /></ToastProvider></MistRoot>));
    expect(host.querySelector('[data-line-range]')?.textContent).toBe('95 – 105');
    expect(host.querySelector('[data-line-verdict="over"]')?.textContent).toBe('Exceeds overfill limit 15');
    expect(host.querySelector('.mist-num')?.textContent).toBe('120');
    expect(host.textContent).toContain('Close based on departed 120');
    expect(host.textContent).not.toContain('Close based on departed 120 ');

    // 4) Approved overShips quota with '项' -> 'items' in en-US, empty unit '', and '项' in zh-CN
    const overApproved = buildFixture('项', 120, 80);
    (overApproved.line as any).overShips = [
      { id: 'os-1', status: 'approved', quantity: 120, max: 105, excess: 15, reason: 'Buyer approved', requesterName: 'Alice' },
    ];
    await act(async () => root.render(<MistRoot><ToastProvider><OrderLineFulfillment state={overApproved.state} order={overApproved.order} line={overApproved.line} go={vi.fn()} /></ToastProvider></MistRoot>));
    const overElEn = host.querySelector('[data-line-overship-approved]')?.textContent;
    expect(overElEn).toBe('Total available to ship 120 items (exceeds overfill limit 15 items)');
    expect(overElEn).not.toMatch(/[\u4e00-\u9fff]/);
    expect(overElEn).not.toContain('  ');

    const overApprovedBlank = buildFixture('', 120, 80);
    (overApprovedBlank.line as any).overShips = [
      { id: 'os-1b', status: 'approved', quantity: 120, max: 105, excess: 15, reason: 'Buyer approved', requesterName: 'Alice' },
    ];
    await act(async () => root.render(<MistRoot><ToastProvider><OrderLineFulfillment state={overApprovedBlank.state} order={overApprovedBlank.order} line={overApprovedBlank.line} go={vi.fn()} /></ToastProvider></MistRoot>));
    expect(host.querySelector('[data-line-overship-approved]')?.textContent).toBe('Total available to ship 120 (exceeds overfill limit 15)');

    // 5) Same approved overShips with '件' -> 'pcs' in en-US
    const overApprovedPcs = buildFixture('件', 120, 80);
    (overApprovedPcs.line as any).overShips = [
      { id: 'os-2', status: 'approved', quantity: 120, max: 105, excess: 15, reason: 'Buyer approved', requesterName: 'Alice' },
    ];
    await act(async () => root.render(<MistRoot><ToastProvider><OrderLineFulfillment state={overApprovedPcs.state} order={overApprovedPcs.order} line={overApprovedPcs.line} go={vi.fn()} /></ToastProvider></MistRoot>));
    expect(host.querySelector('[data-line-overship-approved]')?.textContent).toBe('Total available to ship 120 pcs (exceeds overfill limit 15 pcs)');

    // 6) In zh-CN, approved overShips keeps full Chinese wording and unit with zero extra spaces
    setInterfaceLanguage('zh-CN');
    await act(async () => root.render(<MistRoot><ToastProvider><OrderLineFulfillment state={overApproved.state} order={overApproved.order} line={overApproved.line} go={vi.fn()} /></ToastProvider></MistRoot>));
    expect(host.querySelector('[data-line-overship-approved]')?.textContent).toBe('累计可出 120 项（超出溢装上限 15 项）');
  } finally {
    setInterfaceLanguage('zh-CN');
  }
});
