// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { DataTable, Donut, MistRoot, Sparkline } from '.';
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

it('activates clickable row on Space with preventDefault, without intercepting Space inside inner input/button/textarea', () => {
  const open = vi.fn();
  act(() =>
    root.render(
      <MistRoot>
        <DataTable
          ariaLabel="interactive"
          rows={[{ id: 'r1' }]}
          rowKey={r => r.id}
          onRowClick={open}
          columns={[
            {
              key: 'controls',
              header: 'Controls',
              render: () => (
                <div>
                  <input aria-label="name" />
                  <textarea aria-label="memo" />
                  <button type="button">Inline</button>
                </div>
              ),
            },
          ]}
        />
      </MistRoot>,
    ),
  );

  const row = host.querySelector('[role="row"][data-clickable]') as HTMLElement;
  for (const el of [
    host.querySelector('input') as HTMLElement,
    host.querySelector('textarea') as HTMLElement,
    host.querySelector('button') as HTMLElement,
  ]) {
    const evt = new KeyboardEvent('keydown', { key: ' ', bubbles: true, cancelable: true });
    act(() => { el.dispatchEvent(evt); });
    expect(evt.defaultPrevented).toBe(false);
    expect(open).not.toHaveBeenCalled();
  }

  const rowSpace = new KeyboardEvent('keydown', { key: ' ', bubbles: true, cancelable: true });
  act(() => { row.dispatchEvent(rowSpace); });
  expect(rowSpace.defaultPrevented).toBe(true);
  expect(open).toHaveBeenCalledTimes(1);
});

it('sorts strings naturally with zh-Hans-CN numeric collation and clears stale sort when columns change', () => {
  const rows = [
    { id: '1', code: 'ORD-10', name: '森马' },
    { id: '2', code: 'ORD-2', name: '安踏' },
    { id: '3', code: 'ORD-1', name: '波司登' },
  ];
  const fullCols = [
    { key: 'code', header: '编号', render: (r: typeof rows[number]) => r.code, sortValue: (r: typeof rows[number]) => r.code },
    { key: 'name', header: '客户', render: (r: typeof rows[number]) => r.name, sortValue: (r: typeof rows[number]) => r.name },
  ];
  const reducedCols = [
    { key: 'name', header: '客户', render: (r: typeof rows[number]) => r.name, sortValue: (r: typeof rows[number]) => r.name },
  ];

  function Harness({ compact }: { compact: boolean }) {
    return (
      <MistRoot>
        <DataTable ariaLabel="natural-sort" rows={rows} rowKey={r => r.id} columns={compact ? reducedCols : fullCols} />
      </MistRoot>
    );
  }

  act(() => root.render(<Harness compact={false} />));
  const codeHeader = host.querySelectorAll<HTMLElement>('[role="columnheader"]')[0];
  act(() => codeHeader.click());
  const firstColValues = () =>
    Array.from(host.querySelectorAll<HTMLElement>('[role="row"]:not(.mist-thead)')).map(
      row => row.querySelectorAll('[role="cell"]')[0]?.textContent,
    );
  expect(firstColValues()).toEqual(['ORD-1', 'ORD-2', 'ORD-10']);

  // Natural zh-Hans-CN sorting on Chinese column
  const nameHeader = host.querySelectorAll<HTMLElement>('[role="columnheader"]')[1];
  act(() => nameHeader.click());
  const expectedZh = ['安踏', '波司登', '森马'].sort((a, b) => a.localeCompare(b, 'zh-Hans-CN', { numeric: true, sensitivity: 'base' }));
  const secondColValues = () =>
    Array.from(host.querySelectorAll<HTMLElement>('[role="row"]:not(.mist-thead)')).map(
      row => row.querySelectorAll('[role="cell"]')[1]?.textContent,
    );
  expect(secondColValues()).toEqual(expectedZh);

  // Switch back to sorting by 'code', then remove 'code' column -> sort resets cleanly
  act(() => codeHeader.click());
  expect(codeHeader.getAttribute('aria-sort')).toBe('ascending');
  act(() => root.render(<Harness compact={true} />));
  const remainingHeader = host.querySelectorAll<HTMLElement>('[role="columnheader"]')[0];
  expect(remainingHeader.getAttribute('aria-sort')).toBe('none');
  expect(firstColValues()).toEqual(['森马', '安踏', '波司登']);
});

it('W66 P2-19: clamps negative Donut values and filters non-finite Sparkline points', () => {
  act(() =>
    root.render(
      <MistRoot>
        <Donut
          centerLabel="完成"
          slices={[
            { label: '正常', value: 40, color: 'var(--mist-ok)' },
            { label: '负数', value: -10, color: 'var(--mist-bad)' },
          ]}
        />
        <Sparkline points={[10, Number.NaN, 20, Number.POSITIVE_INFINITY, 30]} />
      </MistRoot>,
    ),
  );
  const arcs = Array.from(host.querySelectorAll<SVGCircleElement>('.mist-donut circle[stroke-dasharray]'));
  expect(arcs).toHaveLength(2);
  for (const arc of arcs) {
    const dash = arc.getAttribute('stroke-dasharray') ?? '';
    expect(dash).not.toMatch(/-/);
    expect(dash).not.toMatch(/NaN/);
  }
  const sparkPaths = Array.from(host.querySelectorAll<SVGPathElement>('.mist-spark path'));
  expect(sparkPaths.length).toBeGreaterThan(0);
  for (const p of sparkPaths) {
    const d = p.getAttribute('d') ?? '';
    expect(d).not.toMatch(/NaN|Infinity/);
  }

  act(() => root.render(<MistRoot><Sparkline points={[Number.NaN, 1, Number.NEGATIVE_INFINITY]} /></MistRoot>));
  expect(host.querySelector('.mist-spark')).toBeNull();
});
