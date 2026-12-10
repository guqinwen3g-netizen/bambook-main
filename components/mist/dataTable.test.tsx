// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { DataTable, MistRoot } from '.';
(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
let host: HTMLElement, root: Root;
beforeEach(() => { host = document.createElement('div'); document.body.append(host); root = createRoot(host); });
afterEach(() => { act(() => root.unmount()); host.remove(); });

it('opens a row from the row itself but leaves in-row controls to their own handlers', () => {
  const open = vi.fn(), act1 = vi.fn();
  act(() => root.render(<MistRoot><DataTable ariaLabel="rows" rows={[{ id: 'a' }]} rowKey={r => r.id} onRowClick={open}
    columns={[{ key: 'id', header: 'ID', render: r => <span data-cell>{r.id}</span> }, { key: 'act', header: '', render: () => <button type="button" onClick={act1}>Act</button> }]} /></MistRoot>));
  const row = host.querySelector('[role="row"][data-clickable]') as HTMLElement;
  act(() => (host.querySelector('[data-cell]') as HTMLElement).click());
  expect(open).toHaveBeenCalledTimes(1);
  act(() => (host.querySelector('button') as HTMLElement).click());
  expect(act1).toHaveBeenCalledTimes(1); expect(open).toHaveBeenCalledTimes(1);
  act(() => { (host.querySelector('button') as HTMLElement).dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); });
  expect(open).toHaveBeenCalledTimes(1);
  act(() => { row.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); });
  expect(open).toHaveBeenCalledTimes(2);
});

it('exposes standard aria-sort state on sortable column headers and avoids observer thrash on unrelated parent renders', () => {
  let observed = 0, disconnected = 0;
  const OriginalRO = globalThis.ResizeObserver;
  class MockRO {
    observe() { observed++; }
    disconnect() { disconnected++; }
    unobserve() {}
  }
  (globalThis as any).ResizeObserver = MockRO;
  try {
    function Harness() {
      const [tick, setTick] = React.useState(0);
      return (
        <MistRoot>
          <button type="button" data-rerender onClick={() => setTick(t => t + 1)}>tick {tick}</button>
          <DataTable
            ariaLabel="orders"
            rows={[{ id: 'b', amount: 20 }, { id: 'a', amount: 10 }]}
            rowKey={r => r.id}
            columns={[
              { key: 'id', header: 'Code', render: r => r.id, sortValue: r => r.id },
              { key: 'amount', header: 'Amount', render: r => r.amount },
            ]}
          />
        </MistRoot>
      );
    }
    act(() => root.render(<Harness />));
    const headers = host.querySelectorAll<HTMLElement>('[role="columnheader"]');
    expect(headers[0].getAttribute('aria-sort')).toBe('none');
    expect(headers[1].getAttribute('aria-sort')).toBeNull();
    act(() => headers[0].click());
    expect(headers[0].getAttribute('aria-sort')).toBe('ascending');
    act(() => headers[0].click());
    expect(headers[0].getAttribute('aria-sort')).toBe('descending');
    act(() => headers[0].click());
    expect(headers[0].getAttribute('aria-sort')).toBe('none');

    const beforeObserve = observed, beforeDisconnect = disconnected;
    act(() => (host.querySelector('[data-rerender]') as HTMLButtonElement).click());
    act(() => (host.querySelector('[data-rerender]') as HTMLButtonElement).click());
    expect(observed).toBe(beforeObserve);
    expect(disconnected).toBe(beforeDisconnect);
  } finally {
    (globalThis as any).ResizeObserver = OriginalRO;
  }
});
